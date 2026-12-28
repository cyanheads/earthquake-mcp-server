/**
 * @fileoverview Read the origin column from the bounded FDSN text query for calendar counts.
 * @module services/origin-times
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { fetchWithTimeout, withRetry } from '@cyanheads/mcp-ts-core/utils';
import {
  HTML_BODY,
  isTransientUpstream,
  makeReqCtx,
  malformedResponse,
  readResponseText,
  withTimeoutExpansion,
} from './upstream-call.js';

/** Single-request FDSN threshold. A full origin page cannot establish completeness. */
export const MAX_ORIGINS = 20_000;

const originTime = z.iso.datetime({ local: true });

/** Keep the original UTC fractions. A malformed row or repeated event invalidates the series. */
export function fetchOriginTimes(
  source: 'USGS' | 'EMSC',
  url: string,
  ctx: Context,
  timeoutMs: number,
  deadlineMs: number,
): Promise<string[]> {
  const operation = `${source}.originTimes`;
  ctx.signal?.throwIfAborted();
  if (deadlineMs <= 0)
    throw serviceUnavailable('The count deadline expired before the origin query.');
  const reqCtx = makeReqCtx(operation, ctx);
  return withRetry(
    withTimeoutExpansion(timeoutMs, async (attempt) => {
      const response = await fetchWithTimeout(
        `${url}&format=text&orderby=time-asc&limit=${MAX_ORIGINS}`,
        attempt.timeoutMs,
        reqCtx,
        { signal: attempt.signal, headers: { Accept: 'text/plain' } },
      );
      if (source === 'EMSC' && response.status === 204) return [];
      const text = await readResponseText(response, source);
      // Even syntactically complete rows in a 206 cover only part of the window.
      if (response.status !== 200) throw malformedResponse(source);
      if (HTML_BODY.test(text))
        throw serviceUnavailable(`${source} returned HTML instead of event times.`);
      const rows = text.trimEnd().split(/\r?\n/);
      const header = rows.shift()?.split('|');
      if (header?.[0] !== '#EventID' || header[1] !== 'Time' || header.length < 3)
        throw malformedResponse(source);

      const seen = new Set<string>();
      return rows.map((row) => {
        const fields = row.split('|');
        const id = fields[0]?.trim();
        const time = fields[1];
        if (
          !id ||
          seen.has(id) ||
          !time ||
          fields.length < header.length ||
          !originTime.safeParse(time).success
        )
          throw malformedResponse(source);
        seen.add(id);
        return time;
      });
    }),
    {
      operation,
      context: reqCtx,
      deadlineMs,
      isTransient: isTransientUpstream,
      baseDelayMs: 1000,
      signal: ctx.signal,
    },
  );
}

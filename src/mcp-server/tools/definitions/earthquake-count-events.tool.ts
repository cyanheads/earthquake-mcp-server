/**
 * @fileoverview Tool definition for counting earthquakes matching filters without fetching full records.
 * @module mcp-server/tools/definitions/earthquake-count-events.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { countSeries, IntervalSchema } from '@/mcp-server/tools/count-series.js';
import { reportDateChanges, resolveDateBounds } from '@/mcp-server/tools/fdsn-dates.js';
import { upstreamRejection } from '@/mcp-server/tools/fdsn-error.js';
import {
  buildQueryParams,
  earthquakeFilterFields,
  filterQueryEcho,
  ignoredUsgsFilters,
  invertedRange,
  queryEchoFields,
} from '@/mcp-server/tools/query-params.js';
import { renderQueryEcho } from '@/mcp-server/tools/schemas.js';
import {
  emscMagnitudeCaseNotice,
  renderNotice,
  unlistedEventTypeListNotice,
  unlistedValueNotice,
} from '@/mcp-server/tools/vocabulary-notice.js';
import { getEmscService } from '@/services/emsc/emsc-service.js';
import { MAX_ORIGINS } from '@/services/origin-times.js';
import { CALL_DEADLINE_MS } from '@/services/upstream-call.js';
import type { EarthquakeQueryParams } from '@/services/usgs/types.js';
import { getUsgsService, type UsgsService } from '@/services/usgs/usgs-service.js';

export const earthquakeCountEvents = tool('earthquake_count_events', {
  title: 'Count Earthquakes',
  description:
    'Count matches, size an earthquake_search_events query or group a trend by UTC day, month or year with interval. Omitting start_time uses 30 days; pass explicit bounds for historical periods. queryEcho reports applied filters/window; ignoredFilters names unsupported EMSC inputs. Circle and independently optional box edges intersect. Both catalogs include non-tectonic events; event_type="earthquake" excludes them on USGS. exceeds_limit marks the 20,000-event single-request threshold, not a retrieval ceiling: search supports offset paging beyond it. max_allowed is 20,000 for USGS, null for EMSC.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    ...earthquakeFilterFields,
    interval: IntervalSchema.optional().describe(
      'Group by UTC calendar period. The first and last periods cover only the requested window. USGS includes the end instant in the last bucket. EMSC excludes it. An extra request reads up to 20,000 origins. A full response leaves the count alone with a notice.',
    ),
    min_felt: earthquakeFilterFields.min_felt.describe(
      'Minimum number of DYFI (Did You Feel It?) reports. ' +
        'Use to count events with confirmed public impact. Only available from USGS.',
    ),
    event_type: earthquakeFilterFields.event_type.describe(
      'Filter by upstream event classification, e.g. "earthquake" to exclude quarry blasts and explosions from the count, or "quarry blast" to count only those; a comma-separated list such as "earthquake,explosion" counts any of them. USGS matches case-insensitively and counts zero for an unlisted value; notice names unlisted values on zero counts and unlisted members of a comma-separated list on nonzero counts. Only available from USGS.',
    ),
    source: z
      .enum(['usgs', 'emsc'])
      .default('usgs')
      .describe(
        'Data source. Both catalogs are global. ' +
          '"usgs" covers global events with PAGER, DYFI, and ShakeMap metadata. ' +
          '"emsc" is an independent global catalog operated by the European-Mediterranean ' +
          'Seismological Centre — use it to cross-check a count from a separate network. ' +
          'It has no PAGER, DYFI, or ShakeMap metadata; its station coverage is densest around ' +
          'Europe and the Mediterranean, so counts of small events differ most by region.',
      ),
  }),

  output: z.object({
    count: z
      .number()
      .describe('Matches in the entire query window, including any periods beyond this page.'),
    buckets: z
      .array(
        z
          .object({
            start: z.string().describe('Start of this calendar period in ISO 8601 UTC.'),
            count: z
              .number()
              .describe('Number of matching origins in this period, including zero.'),
          })
          .describe('One UTC calendar period.'),
      )
      .optional()
      .describe(
        'Up to 366 periods in chronological order, returned only for a complete origin query.',
      ),
    nextStart: z
      .string()
      .optional()
      .describe(
        'First period beyond this page. Use as start_time with the same end_time, interval and filters. The next count covers the remaining window.',
      ),
    max_allowed: z
      .number()
      .nullable()
      .describe(
        'Upstream single-request threshold: 20000 for USGS; null because EMSC count omits it. Offset paging can retrieve larger sets.',
      ),
    source: z.enum(['usgs', 'emsc']).describe('Data source used.'),
    exceeds_limit: z
      .boolean()
      .describe(
        'Count exceeds the single-request threshold (20000 for EMSC despite null max_allowed). Use search offset paging or narrower filters.',
      ),
  }),

  // A count is a single number with no context of its own — the window and filters
  // it covers have to travel with it, including the server-resolved 30-day default.
  // Populated via ctx.enrich(...) so it reaches structuredContent and content[].
  enrichment: {
    queryEcho: z
      .object({
        ...queryEchoFields,
        interval: IntervalSchema.optional().describe('Requested UTC grouping, applied locally.'),
      })
      .optional()
      .describe(
        'Effective filters, time bounds and any requested grouping. A filter absent here was not sent upstream. With interval, an omitted end_time is pinned to the call time.',
      ),
    ignoredFilters: z
      .array(z.string().describe('Name of an input filter that was not applied.'))
      .optional()
      .describe(
        'USGS-only filters supplied in the input but not sent upstream because source=emsc ' +
          'does not support them. The count is NOT constrained by these — re-run with ' +
          'source=usgs to apply them. Absent when every supplied filter was applied.',
      ),
    notice: z
      .string()
      .optional()
      .describe(
        'Reports unavailable buckets, rolled timestamps and USGS fractional-second truncation. On a count of zero, names supplied event_type, magnitude_type, or product_type values USGS does not list, with likely matches, or for EMSC suggests "mw" for "mww" or a lowercase magnitude_type spelling. On a nonzero USGS count, names any unlisted members of a comma-separated event_type. Absent when none applies.',
      ),
  },

  enrichmentTrailer: {
    queryEcho: { render: renderQueryEcho },
    ignoredFilters: {
      render: (f) =>
        `**Ignored filters (not supported by EMSC, not sent upstream):** ${(f ?? []).join(', ')} — ` +
        'this count is NOT constrained by the listed filters. Re-run with source=usgs to apply them.',
    },
    notice: { render: renderNotice },
  },

  errors: [
    {
      reason: 'invalid_date',
      code: JsonRpcErrorCode.ValidationError,
      when: 'An origin bound or update cutoff has an invalid date or time component.',
      recovery:
        'Use month 01–12, day 01–31, hour 00–24, minute 00–59 and second 00–60, e.g. 2026-03-01T00:00:00Z.',
    },
    {
      reason: 'invalid_range',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Minimum magnitude or depth exceeds its maximum, or start_time is after end_time.',
      recovery: 'Swap or correct the named bounds; equal bounds and single bounds are accepted.',
    },
    {
      reason: 'invalid_radius',
      code: JsonRpcErrorCode.ValidationError,
      when: 'latitude or longitude provided without radius_km, or vice versa.',
      recovery: 'Provide latitude, longitude, and radius_km together for a location-based count.',
    },
    {
      reason: 'invalid_bounding_box',
      code: JsonRpcErrorCode.ValidationError,
      when: 'min_latitude exceeds max_latitude, or min_longitude exceeds max_longitude.',
      recovery:
        'Swap the inverted pair so the minimum is not above the maximum. An equal pair is a ' +
        'valid degenerate box. To cross the antimeridian, keep min_longitude below ' +
        'max_longitude and extend max_longitude past 180 (or min_longitude below -180).',
    },
    {
      reason: 'source_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Selected source API returns a 5xx, serves HTML or an unreadable body, or is unreachable.',
      retryable: true,
      recovery: 'Try the other source (usgs or emsc) or retry after a short delay.',
    },
    {
      reason: 'source_timeout',
      code: JsonRpcErrorCode.Timeout,
      when: 'Selected source API did not answer before the request deadline.',
      retryable: true,
      recovery:
        'Narrow the time range or raise min_magnitude so the upstream count scans a smaller ' +
        'window, then retry. Counts over multi-year spans are the usual cause.',
    },
    {
      reason: 'upstream_rejected',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'The source API rejected the query parameters and explained why in its response body.',
      recovery:
        'Read the upstream reason in the error message — it names the offending parameter and ' +
        'the accepted format. Correct that parameter and call again.',
    },
    {
      reason: 'upstream_rejected_no_reason',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'The source API rejected the query but its response body carried no usable explanation.',
      recovery:
        'The service named no offending parameter. Re-check the parameters you supplied — ' +
        'time range format, magnitude bounds, and the lat/lon/radius trio are the usual causes — ' +
        'or retry with the other source to see whether it accepts the same query.',
    },
  ],

  async handler(input, ctx) {
    // Pin the window across the count and text requests, including a continuation's end.
    let end_time = input.end_time;
    if (input.interval && end_time === undefined) {
      const now = new Date();
      if (input.source === 'usgs') now.setUTCMilliseconds(0);
      end_time = now.toISOString();
    }
    const dates = resolveDateBounds({ ...input, end_time }, input.source);
    if (dates.invalidDate)
      throw ctx.fail('invalid_date', dates.invalidDate, { ...ctx.recoveryFor('invalid_date') });
    const rangeError = invertedRange(input, dates);
    if (rangeError)
      throw ctx.fail('invalid_range', rangeError, { ...ctx.recoveryFor('invalid_range') });
    const latProvided = input.latitude != null;
    const lonProvided = input.longitude != null;
    const radiusProvided = input.radius_km != null;

    if (
      (latProvided || lonProvided || radiusProvided) &&
      !(latProvided && lonProvided && radiusProvided)
    ) {
      throw ctx.fail(
        'invalid_radius',
        'Radius search requires latitude, longitude, and radius_km — provide all three together.',
        { ...ctx.recoveryFor('invalid_radius') },
      );
    }

    // Only a strictly inverted pair is wrong. An equal pair is a degenerate box both
    // providers answer with real events, so rejecting it would invent a restriction
    // neither upstream imposes.
    if (
      input.min_latitude != null &&
      input.max_latitude != null &&
      input.min_latitude > input.max_latitude
    ) {
      throw ctx.fail(
        'invalid_bounding_box',
        `min_latitude (${input.min_latitude}) is above max_latitude (${input.max_latitude}).`,
        { ...ctx.recoveryFor('invalid_bounding_box') },
      );
    }
    if (
      input.min_longitude != null &&
      input.max_longitude != null &&
      input.min_longitude > input.max_longitude
    ) {
      throw ctx.fail(
        'invalid_bounding_box',
        `min_longitude (${input.min_longitude}) is above max_longitude (${input.max_longitude}).`,
        { ...ctx.recoveryFor('invalid_bounding_box') },
      );
    }

    ctx.log.info('Counting earthquakes', {
      source: input.source,
      start_time: input.start_time,
      min_magnitude: input.min_magnitude,
    });

    // Shared builder applies the documented 30-day start-time default server-side
    const params: EarthquakeQueryParams = buildQueryParams(input, dates);
    const dateNotices = reportDateChanges(dates.changes, ctx);
    // The call's budget, armed before the count's own: the vocabulary lookup gets what remains.
    const deadline = Date.now() + CALL_DEADLINE_MS;

    const service = input.source === 'emsc' ? getEmscService() : getUsgsService();
    let result: Awaited<ReturnType<UsgsService['countEvents']>>;
    try {
      result = await service.countEvents(params, ctx);
    } catch (err) {
      if (err instanceof McpError && err.code === JsonRpcErrorCode.ServiceUnavailable) {
        throw ctx.fail(
          'source_unavailable',
          err.message,
          {
            ...ctx.recoveryFor('source_unavailable'),
            ...(err.data?.retryable === false
              ? {
                  retryable: false,
                  recovery: {
                    hint: 'Do not retry this source: it does not implement the operation. Change source to the other catalog (usgs or emsc).',
                  },
                }
              : {}),
          },
          { cause: err },
        );
      }
      // A timeout classifies as Timeout, not ServiceUnavailable — it needs its own
      // branch or it bypasses the contract and reaches the caller with no recovery hint.
      if (err instanceof McpError && err.code === JsonRpcErrorCode.Timeout) {
        throw ctx.fail('source_timeout', err.message, {
          ...ctx.recoveryFor('source_timeout'),
        });
      }
      // A 4xx means the upstream rejected the parameters, and its body usually says
      // which one. The framework leaves that body out of the message, so fold it in
      // here — otherwise content[]-only clients see a bare status code. A body with no
      // usable reason still gets a contract reason of its own, so the raw upstream text
      // (which echoes an internal hostname) never substitutes for an explanation.
      const rejection = upstreamRejection(err);
      if (rejection) {
        const source = input.source.toUpperCase();
        if (rejection.reason != null) {
          throw ctx.fail(
            'upstream_rejected',
            `${source} rejected the query: ${rejection.reason}`,
            { ...ctx.recoveryFor('upstream_rejected'), status: rejection.status },
            { cause: err },
          );
        }
        throw ctx.fail(
          'upstream_rejected_no_reason',
          `${source} rejected the query (HTTP ${rejection.status}) — the service gave no reason.`,
          { ...ctx.recoveryFor('upstream_rejected_no_reason'), status: rejection.status },
          { cause: err },
        );
      }
      throw err;
    }

    const series =
      input.interval && dates.endTime !== undefined
        ? await countSeries(
            result.count,
            input.interval,
            input.source,
            dates.startTime,
            dates.endTime,
            () => service.originTimes(params, ctx, deadline),
            ctx,
          )
        : undefined;
    const { count = result.count, notice: seriesNotice, ...page } = series ?? {};
    const exceedsLimit = series?.buckets
      ? count > (result.maxAllowed ?? MAX_ORIGINS)
      : result.exceedsLimit;
    ctx.log.info('Count completed', {
      source: input.source,
      count,
      exceeds_limit: exceedsLimit,
    });

    // Echo the effective upstream parameters — the shared echo drops the USGS-only
    // filters for EMSC, which buildFdsnQuery does not send.
    ctx.enrich({
      queryEcho: {
        ...filterQueryEcho(params, input.source),
        source: input.source,
        ...(input.interval ? { interval: input.interval } : {}),
      },
    });

    // An absence from queryEcho is too quiet a signal that a supplied filter never
    // constrained the count — name the dropped filters outright.
    const ignoredFilters = ignoredUsgsFilters(input, input.source);
    if (ignoredFilters.length > 0) ctx.enrich({ ignoredFilters });

    const vocabularyNotice =
      count === 0
        ? input.source === 'usgs'
          ? await unlistedValueNotice(params, ctx, deadline)
          : emscMagnitudeCaseNotice(params.magnitudeType)
        : input.source === 'usgs'
          ? await unlistedEventTypeListNotice(params.eventType, ctx, deadline)
          : undefined;
    const notice = [...dateNotices, vocabularyNotice, seriesNotice].filter(Boolean).join(' ');
    if (notice) ctx.enrich.notice(notice);

    return {
      count,
      ...page,
      max_allowed: result.maxAllowed,
      source: input.source,
      exceeds_limit: exceedsLimit,
    };
  },

  format: (result) => {
    const lines: string[] = [
      `**Source:** ${result.source.toUpperCase()}`,
      `**Count:** ${result.count}`,
      `**Max allowed:** ${result.max_allowed ?? 'Not reported by EMSC'}`,
      `**Exceeds limit:** ${result.exceeds_limit ? 'Yes — above the single-request threshold. Use search offset paging or narrower filters.' : 'No'}`,
    ];
    if (result.buckets) {
      lines.push('', '| Period start (UTC) | Count |', '|---|---:|');
      for (const bucket of result.buckets) lines.push(`| ${bucket.start} | ${bucket.count} |`);
    }
    if (result.nextStart)
      lines.push(
        '',
        `**Next start:** ${result.nextStart} — the count includes later periods. Continue with this start_time and the same end_time, interval and filters.`,
      );
    return [{ type: 'text', text: lines.join('\n') }];
  },
});

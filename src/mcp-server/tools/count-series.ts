/**
 * @fileoverview Calendar pages for earthquake counts. Only the series is paged.
 * @module mcp-server/tools/count-series
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { MAX_ORIGINS } from '@/services/origin-times.js';
import { isCancellation } from '@/services/upstream-call.js';
import { isAfter, parseBound } from './fdsn-dates.js';

/** Group origins on UTC calendar boundaries, never fixed month or year lengths. */
export const IntervalSchema = z.enum(['day', 'month', 'year']);

type Interval = z.infer<typeof IntervalSchema>;
type Series = {
  count: number;
  buckets?: { start: string; count: number }[];
  nextStart?: string;
  notice?: string;
};

function startOfPeriod(ms: number, interval: Interval) {
  const date = new Date(ms);
  date.setUTCHours(0, 0, 0, 0);
  if (interval !== 'day') date.setUTCDate(1);
  if (interval === 'year') date.setUTCMonth(0);
  return date;
}

const TOO_MANY =
  'No buckets returned. The catalog may have more events than one 20,000-row query can cover. Shorten the window or raise min_magnitude.';
const UNAVAILABLE =
  'The catalog count is available, but the event times needed for buckets could not be verified. Retry or shorten the window.';

/** Keep the primary count if the secondary read cannot establish a complete series. */
export async function countSeries(
  count: number,
  interval: Interval,
  source: 'usgs' | 'emsc',
  startTime: string,
  endTime: string,
  readTimes: () => Promise<string[]>,
  ctx: Context,
): Promise<Series> {
  if (count > MAX_ORIGINS) return { count, notice: TOO_MANY };
  const start = parseBound(startTime);
  const end = parseBound(endTime);
  if (!start?.comparable || !end?.comparable) return { count, notice: UNAVAILABLE };
  let times: string[];
  try {
    times = await readTimes();
  } catch (error) {
    if (isCancellation(error, ctx) || !(error instanceof McpError)) throw error;
    ctx.log.warning('Calendar count could not read event times', { code: error.code });
    return { count, notice: UNAVAILABLE };
  }
  if (times.length >= MAX_ORIGINS) return { count, notice: TOO_MANY };

  /**
   * A window ending exactly at midnight does not create an extra empty day.
   * USGS can include the endpoint itself, so fold it into the final bucket.
   * A nonzero fractional tail, even below 1 ms, opens the next period.
   */
  const lastMs = end.timeMs - (end.timeMs > start.timeMs && !/[1-9]/.test(end.fraction) ? 1 : 0);
  const counts = new Map<number, number>();
  for (const time of times) {
    const origin = parseBound(time);
    if (!origin?.comparable || isAfter(start, origin)) return { count, notice: UNAVAILABLE };
    if (source === 'emsc' ? !isAfter(end, origin) : isAfter(origin, end))
      return { count, notice: UNAVAILABLE };
    const key = startOfPeriod(Math.min(origin.timeMs, lastMs), interval).getTime();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const cursor = startOfPeriod(start.timeMs, interval);
  const buckets = [];
  while (cursor.getTime() <= lastMs && buckets.length < 366) {
    buckets.push({ start: cursor.toISOString(), count: counts.get(cursor.getTime()) ?? 0 });
    if (interval === 'day') cursor.setUTCDate(cursor.getUTCDate() + 1);
    else if (interval === 'month') cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    else cursor.setUTCFullYear(cursor.getUTCFullYear() + 1);
  }
  return {
    count: times.length,
    buckets,
    ...(cursor.getTime() <= lastMs ? { nextStart: cursor.toISOString() } : {}),
  };
}

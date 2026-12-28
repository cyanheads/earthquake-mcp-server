/**
 * @fileoverview Resolve FDSN origin bounds and the independent catalog update cutoff.
 * @module mcp-server/tools/fdsn-dates
 */

import type { Context } from '@cyanheads/mcp-ts-core';

/** Keep the advertised grammar independent of component validation and rollover. */
export const FDSN_TIMESTAMP_PATTERN =
  /^\d{4}(-\d{1,2}(-\d{1,2})?)?([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/** Splits a timestamp into its year / month / day parts and whatever trails them. */
const FDSN_DATE_PARTS = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?(.*)$/;

/**
 * Canonicalize a caller-supplied timestamp so both upstreams answer the same question.
 * Zero-pads an unpadded month or day and expands a bare year (or year-month) to the first
 * day of the period — `2020` means nothing to USGS (HTTP 200, zero matches) and means
 * `2020-01-01` to EMSC, so the divergence is resolved here rather than left to `source`.
 * Date-only bounds use explicit midnight (`T00:00:00`) so EMSC cannot interpret an end
 * date as the whole named day. Existing time and timezone suffixes remain untouched.
 */
export function normalizeFdsnTimestamp(value: string): string {
  const parts = FDSN_DATE_PARTS.exec(value);
  const year = parts?.[1];
  if (year === undefined) return value;
  const month = (parts?.[2] ?? '1').padStart(2, '0');
  const day = (parts?.[3] ?? '1').padStart(2, '0');
  return `${year}-${month}-${day}${parts?.[4] || 'T00:00:00'}`;
}

const DATE_FIELDS = ['start_time', 'end_time', 'updated_after'] as const;
type DateField = (typeof DATE_FIELDS)[number];
type DateChange = {
  field: DateField;
  supplied: string;
  forwarded: string;
  kind: 'Rolled' | 'Truncated';
};

/**
 * Use UTC component arithmetic for hour 24, second 60, years 0000–0099 and
 * offsets outside Date.parse's grammar. Keep the decimal digits out of Date
 * so neither range checks nor the EMSC window lose fractional precision.
 */
export function parseBound(supplied: string) {
  const canonical = normalizeFdsnTimestamp(supplied);
  const parts = FDSN_TIMESTAMP_PATTERN.exec(canonical);
  if (!parts) return;
  const month = Number(canonical.slice(5, 7));
  const day = Number(canonical.slice(8, 10));
  const hour = Number(canonical.slice(11, 13));
  const minute = Number(canonical.slice(14, 16));
  const second = Number(parts[4]?.slice(1, 3) ?? 0);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 24 || minute > 59 || second > 60)
    return;

  const zone = parts[6] ?? '';
  const zoned = zone !== '' && zone !== 'Z';
  const hours = zoned ? Number(zone.slice(1, 3)) : 0;
  const minutes = zoned ? Number(zone.slice(-2)) : 0;
  const offsetMinutes = (hours * 60 + minutes) * (zone.startsWith('-') ? -1 : 1);
  const date = new Date(0);
  date.setUTCFullYear(Number(canonical.slice(0, 4)), month - 1, day);
  date.setUTCHours(hour, minute, second);
  const timeMs = date.getTime() - offsetMinutes * 60_000;
  const fraction = parts[5]?.slice(1) ?? '';
  // USGS honors offsets through ±24:59. Leave larger offsets and five-digit years to the provider.
  const comparable = hours <= 24 && minutes <= 59 && date.getUTCFullYear() <= 9999;
  const iso = date.toISOString();
  const rolled = comparable
    ? `${iso.slice(0, 10)}${canonical[10]}${iso.slice(11, parts[4] ? 19 : 16)}${parts[5] ?? ''}${zone}`
    : canonical;
  return { supplied, canonical, rolled, timeMs, fraction, comparable };
}

type Bound = NonNullable<ReturnType<typeof parseBound>>;

/** Compare UTC instants without rounding sub-millisecond catalog times. */
export function isAfter(start: Bound, end: Bound): boolean {
  if (!start.comparable || !end.comparable) return false;
  if (start.timeMs !== end.timeMs) return start.timeMs > end.timeMs;
  const precision = Math.max(start.fraction.length, end.fraction.length);
  return start.fraction.padEnd(precision, '0') > end.fraction.padEnd(precision, '0');
}

function defaultStartTime(end: Bound | undefined, source: 'usgs' | 'emsc'): string {
  const start = new Date((end?.timeMs ?? Date.now()) - 30 * 86_400_000);
  if (source === 'usgs') start.setUTCMilliseconds(0);
  const iso = start.toISOString();
  if (!end || source === 'usgs') return iso;
  const fraction = end.fraction.padEnd(3, '0');
  const digits = /[1-9]/.test(fraction.slice(3)) ? fraction : fraction.slice(0, 3);
  return `${iso.slice(0, -4)}${digits}Z`;
}

/** Validate the components, compare the rolled origins, then apply provider precision. */
export function resolveDateBounds(
  input: Partial<Record<DateField, string | undefined>>,
  source: 'usgs' | 'emsc',
) {
  const dates: Partial<Record<DateField, Bound>> = {};
  const changes: DateChange[] = [];
  for (const field of DATE_FIELDS) {
    const supplied = input[field];
    if (supplied === undefined) continue;
    const parsed = parseBound(supplied);
    if (!parsed) return { invalidDate: `Invalid ${field} "${supplied}".` } as const;
    dates[field] = parsed;
    if (parsed.rolled !== parsed.canonical)
      changes.push({ field, supplied, forwarded: parsed.rolled, kind: 'Rolled' });
  }
  const { start_time: start, end_time: end } = dates;
  const inverted = start && end && isAfter(start, end);
  const forward = (field: DateField) => {
    const bound = dates[field];
    if (!bound) return;
    if (source === 'emsc' || !/[1-9]/.test(bound.fraction)) return bound.rolled;
    const forwarded = bound.rolled.replace(/\.\d+/, '');
    changes.push({ field, supplied: bound.supplied, forwarded, kind: 'Truncated' });
    return forwarded;
  };
  return {
    startTime: forward('start_time') ?? defaultStartTime(end, source),
    endTime: forward('end_time'),
    updatedAfter: forward('updated_after'),
    changes,
    inverted,
  };
}

/** Log only caller-supplied adjustments, then join them with the tool's other notices. */
export function reportDateChanges(changes: readonly DateChange[], ctx: Context): string[] {
  return changes.map(({ field, supplied, forwarded, kind }) => {
    ctx.log.info(`${kind} earthquake time bound`, { field, supplied, forwarded });
    const message = `${kind} ${field} from "${supplied}" to "${forwarded}".`;
    return kind === 'Rolled'
      ? message
      : `${message} The server sends whole seconds to USGS because it handles fractions inconsistently. Events within that second can fall on the wrong side of the cutoff.`;
  });
}

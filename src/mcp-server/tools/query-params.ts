/**
 * @fileoverview Shared tool-input filter schema and FDSN query-param builder for
 * earthquake_search_events and earthquake_count_events. Owns the single copy of every filter validator
 * the two tools share. Uses the resolved times from fdsn-dates, echoes the
 * filters that were actually sent, and names the USGS-only filters an EMSC query drops so
 * both tools can report them.
 * @module mcp-server/tools/query-params
 */

import { z } from '@cyanheads/mcp-ts-core';
import { FDSN_TIMESTAMP_PATTERN, type resolveDateBounds } from '@/mcp-server/tools/fdsn-dates.js';
import { type EarthquakeQueryParams, MAX_RADIUS_KM } from '@/services/usgs/types.js';

const timestamp = z
  .string()
  .regex(
    FDSN_TIMESTAMP_PATTERN,
    'Must be an ISO 8601 date or date-time, e.g. "2026-01-01", "2026-1-1", "2026-05-23T00:00:00", or "2026-05-23T00:00:00.000Z". A bare year expands to January 1st. Slash-separated dates and relative phrases are not accepted.',
  )
  .optional();
const dateRules =
  'Day overflow, hour 24 and second 60 roll forward with a notice. The server drops nonzero fractions for USGS with a notice and preserves them for EMSC.';

type ResolvedDates = Extract<ReturnType<typeof resolveDateBounds>, { startTime: string }>;

/**
 * Filter validators shared by the earthquake_search_events and earthquake_count_events input schemas.
 * Each tool spreads this object into its own `z.object({ ...earthquakeFilterFields, ... })`
 * and re-describes only the fields whose tool-specific wording earns it, so the bounds
 * themselves exist in exactly one place.
 */
export const earthquakeFilterFields = {
  start_time: timestamp.describe(
    `Start of the origin window as ISO 8601 (e.g. "2026-01-01" or "2026-05-23T00:00:00"). A bare year expands to January 1st, single-digit months and days are padded, and dates resolve to midnight. Offsetless times use UTC. Timezone suffixes are preserved. Defaults to 30 days before end_time or now. ${dateRules}`,
  ),
  end_time: timestamp.describe(
    `End of the origin window in the same forms as start_time. Dates mean midnight at the start of the named day. Defaults to now. ${dateRules}`,
  ),
  updated_after: timestamp.describe(
    `Only events updated after this timestamp, in the same forms as start_time. Independent of origin time. The default 30-day origin window still applies, so set start_time for older events. ${dateRules}`,
  ),
  min_magnitude: z
    .number()
    .min(-1)
    .max(10)
    .optional()
    .describe(
      'Minimum magnitude (Richter or equivalent). ' +
        'M2.5+ is felt by some people; M5+ can cause damage; M7+ is major.',
    ),
  max_magnitude: z.number().min(-1).max(10).optional().describe('Maximum magnitude.'),
  latitude: z
    .number()
    .min(-90)
    .max(90)
    .optional()
    .describe('Latitude for radius search. Requires longitude and radius_km.'),
  longitude: z
    .number()
    .min(-180)
    .max(180)
    .optional()
    .describe('Longitude for radius search. Requires latitude and radius_km.'),
  radius_km: z
    .number()
    .min(0)
    .max(MAX_RADIUS_KM)
    .optional()
    .describe(
      `Search radius in kilometers from the lat/lon point. Max ${MAX_RADIUS_KM}, the ceiling USGS enforces — half the Earth's great-circle circumference. Converted to degrees for EMSC (1° ≈ 111.2 km).`,
    ),
  min_latitude: z
    .number()
    .min(-90)
    .max(90)
    .optional()
    .describe(
      'Southern edge of a bounding-box search, in degrees. Independent of the other three ' +
        'box parameters — supply any of them. Must not exceed max_latitude when both are given.',
    ),
  max_latitude: z
    .number()
    .min(-90)
    .max(90)
    .optional()
    .describe('Northern edge of a bounding-box search, in degrees.'),
  min_longitude: z
    .number()
    .min(-360)
    .max(360)
    .optional()
    .describe(
      'Western edge of a bounding-box search, in degrees. Range extends beyond ±180 so a box ' +
        'can cross the antimeridian (e.g. min_longitude=170, max_longitude=190) — always keep ' +
        'min_longitude at or below max_longitude rather than inverting the pair.',
    ),
  max_longitude: z
    .number()
    .min(-360)
    .max(360)
    .optional()
    .describe('Eastern edge of a bounding-box search, in degrees.'),
  min_depth_km: z
    .number()
    .min(-100)
    .max(1000)
    .optional()
    .describe(
      'Minimum depth in kilometers. Bounded to the documented -100 to 1000 km catalog envelope. ' +
        'Shallow quakes (0–70 km) typically cause more surface damage than deep quakes (>300 km).',
    ),
  max_depth_km: z
    .number()
    .min(-100)
    .max(1000)
    .optional()
    .describe(
      'Maximum depth in kilometers. Bounded to the documented -100 to 1000 km catalog envelope.',
    ),
  alert_level: z
    .enum(['green', 'yellow', 'orange', 'red'])
    .optional()
    .describe(
      'Minimum PAGER alert level. PAGER estimates economic loss and casualties. ' +
        '"green" = minimal impact; "red" = extreme. Only available from USGS.',
    ),
  min_felt: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      'Minimum number of DYFI (Did You Feel It?) reports. ' +
        'Use to find events with confirmed public impact. Only available from USGS.',
    ),
  min_significance: z
    .number()
    .int()
    .optional()
    .describe(
      'Minimum USGS significance score (0–2000+). ' +
        'Combines magnitude, felt reports, and PAGER estimates. ' +
        'Significant events typically score 600+. Only available from USGS.',
    ),
  min_mmi: z
    .number()
    .min(1)
    .max(12)
    .optional()
    .describe(
      'Minimum ShakeMap intensity on the Modified Mercalli scale (1–12): the strongest shaking USGS modeled on land for the event, e.g. 7 for very strong shaking; shaking offshore can be stronger and is not matched. Finds shaking a magnitude floor or alert_level misses. An event without a ShakeMap, or whose ShakeMap has no intensity on land, never matches; product_type "shakemap" requires one at any intensity. Only available from USGS.',
    ),
  min_cdi: z
    .number()
    .min(1)
    .max(12)
    .optional()
    .describe(
      'Minimum DYFI (Did You Feel It?) community intensity (1–12): the strongest shaking people reported for the event. An event without DYFI reports never matches. Only available from USGS.',
    ),
  event_type: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      'Filter by upstream event classification, e.g. "earthquake" to exclude quarry blasts and explosions, or "quarry blast" to see only those; a comma-separated list such as "earthquake,explosion" matches any of them. USGS matches case-insensitively and matches no events for an unlisted value; notice names unlisted values on empty results and unlisted members of a comma-separated list on nonzero first pages and counts. Only available from USGS.',
    ),
  magnitude_type: z
    .string()
    .trim()
    .optional()
    .describe(
      'Magnitude type, e.g. "mb" or "mww" on USGS; both sources. USGS matches case-insensitively. EMSC matches its own types case-sensitively, including lowercase "mb" and "mw" and historical uppercase "ML" and "MD"; EMSC has no "mww" and uses "mw" for moment magnitude. Blank means omitted.',
    ),
  product_type: z
    .string()
    .trim()
    .optional()
    .describe(
      'Required product type, e.g. "moment-tensor" (hyphenated, unlike the moment_tensor detail group); USGS only, matched case-insensitively. Blank means omitted.',
    ),
  review_status: z
    .string()
    .trim()
    .pipe(z.enum(['', 'automatic', 'reviewed']))
    .optional()
    .describe(
      'USGS review status: automatic or reviewed. Blank means omitted; unsupported by EMSC.',
    ),
};

const earthquakeFilterSchema = z.object(earthquakeFilterFields);

/** Filter inputs shared by the earthquake_search_events and earthquake_count_events input schemas. */
export type EarthquakeFilterInput = z.infer<typeof earthquakeFilterSchema>;

/**
 * Filters only the USGS FDSN API implements — EMSC has no equivalent parameter.
 * EMSC's endpoint rejects `eventtype`, `minmmi`, and `mincdi` outright with HTTP 400,
 * so forwarding one would fail the query rather than merely go unapplied.
 * The bounding box is deliberately absent: both providers
 * implement the FDSN rectangle parameters identically.
 */
const USGS_ONLY_FILTERS = [
  'alert_level',
  'event_type',
  'min_cdi',
  'min_felt',
  'min_mmi',
  'min_significance',
  'product_type',
  'review_status',
] as const;

/**
 * Name the USGS-only filters the caller supplied that will not reach the upstream
 * query. Empty for a USGS query, where every filter is sent.
 */
export function ignoredUsgsFilters(
  input: EarthquakeFilterInput,
  source: 'usgs' | 'emsc',
): string[] {
  if (source !== 'emsc') return [];
  return USGS_ONLY_FILTERS.filter((name) => input[name] != null && input[name] !== '');
}

/** Return a strictly inverted pair after resolving supported calendar rollovers. */
export function invertedRange(
  input: EarthquakeFilterInput,
  { inverted }: ResolvedDates,
): string | undefined {
  for (const [min, max] of [
    ['min_magnitude', 'max_magnitude'],
    ['min_depth_km', 'max_depth_km'],
  ] as const) {
    if (input[min] != null && input[max] != null && input[min] > input[max])
      return `${min} (${input[min]}) is above ${max} (${input[max]}).`;
  }
  if (inverted) return `start_time (${input.start_time}) is after end_time (${input.end_time}).`;
  return undefined;
}

/**
 * Build FDSN query params from filters and the resolved provider timestamps.
 * filterQueryEcho uses this same result to mirror the adapter's wire values.
 */
export function buildQueryParams(
  input: EarthquakeFilterInput,
  { startTime, endTime, updatedAfter }: ResolvedDates,
): EarthquakeQueryParams {
  return {
    startTime,
    ...(endTime != null ? { endTime } : {}),
    ...(updatedAfter != null ? { updatedAfter } : {}),
    ...(input.min_magnitude != null ? { minMagnitude: input.min_magnitude } : {}),
    ...(input.max_magnitude != null ? { maxMagnitude: input.max_magnitude } : {}),
    ...(input.latitude != null ? { latitude: input.latitude } : {}),
    ...(input.longitude != null ? { longitude: input.longitude } : {}),
    ...(input.radius_km != null ? { radiusKm: input.radius_km } : {}),
    ...(input.min_latitude != null ? { minLatitude: input.min_latitude } : {}),
    ...(input.max_latitude != null ? { maxLatitude: input.max_latitude } : {}),
    ...(input.min_longitude != null ? { minLongitude: input.min_longitude } : {}),
    ...(input.max_longitude != null ? { maxLongitude: input.max_longitude } : {}),
    ...(input.min_depth_km != null ? { minDepthKm: input.min_depth_km } : {}),
    ...(input.max_depth_km != null ? { maxDepthKm: input.max_depth_km } : {}),
    ...(input.alert_level != null ? { alertLevel: input.alert_level } : {}),
    ...(input.min_felt != null ? { minFelt: input.min_felt } : {}),
    ...(input.min_significance != null ? { minSignificance: input.min_significance } : {}),
    ...(input.min_mmi != null ? { minMmi: input.min_mmi } : {}),
    ...(input.min_cdi != null ? { minCdi: input.min_cdi } : {}),
    // USGS does not trim list members, so "earthquake, explosion" would match " explosion"
    // against nothing while the earthquakes keep the result nonzero and unexplained.
    ...(input.event_type != null
      ? {
          eventType: input.event_type
            .split(',')
            .map((member) => member.trim())
            .join(','),
        }
      : {}),
    ...(input.magnitude_type ? { magnitudeType: input.magnitude_type } : {}),
    ...(input.product_type ? { productType: input.product_type } : {}),
    ...(input.review_status ? { reviewStatus: input.review_status } : {}),
  };
}

/** Effective filters echoed by both tools. Search adds paging and ordering. */
export const queryEchoFields = {
  start_time: z
    .string()
    .optional()
    .describe('Applied start time; defaults to 30 days before end/now.'),
  end_time: z
    .string()
    .optional()
    .describe('Applied end time; absent means upstream current-time default.'),
  updated_after: z
    .string()
    .optional()
    .describe('Applied catalog update cutoff, independent of the origin window.'),
  min_magnitude: z.number().optional().describe('Applied minimum magnitude.'),
  max_magnitude: z.number().optional().describe('Applied maximum magnitude.'),
  latitude: z.number().optional().describe('Circle latitude, degrees.'),
  longitude: z.number().optional().describe('Circle longitude, degrees.'),
  radius_km: z
    .number()
    .optional()
    .describe('Search radius in km sent upstream (converted to degrees for EMSC).'),
  min_latitude: z
    .number()
    .optional()
    .describe('Southern bounding-box edge sent upstream, in degrees.'),
  max_latitude: z
    .number()
    .optional()
    .describe('Northern bounding-box edge sent upstream, in degrees.'),
  min_longitude: z
    .number()
    .optional()
    .describe('Western bounding-box edge sent upstream, in degrees.'),
  max_longitude: z
    .number()
    .optional()
    .describe('Eastern bounding-box edge sent upstream, in degrees.'),
  min_depth_km: z.number().optional().describe('Applied minimum depth, km.'),
  max_depth_km: z.number().optional().describe('Applied maximum depth, km.'),
  alert_level: z.string().optional().describe('Applied minimum PAGER alert; absent for EMSC.'),
  min_felt: z.number().optional().describe('Applied minimum DYFI response count; absent for EMSC.'),
  min_significance: z
    .number()
    .optional()
    .describe('Applied minimum significance; absent for EMSC.'),
  min_mmi: z
    .number()
    .optional()
    .describe('Applied minimum ShakeMap intensity on land (MMI); absent for EMSC.'),
  min_cdi: z
    .number()
    .optional()
    .describe('Applied minimum DYFI community intensity (CDI); absent for EMSC.'),
  event_type: z.string().optional().describe('Applied event type; absent for EMSC.'),
  magnitude_type: z.string().optional().describe('Applied magnitude type.'),
  product_type: z.string().optional().describe('Applied required product; USGS only.'),
  review_status: z
    .enum(['automatic', 'reviewed'])
    .optional()
    .describe('Applied review status; USGS only.'),
  source: z.enum(['usgs', 'emsc']).describe('Data source queried.'),
};

/**
 * Echo of the shared filters an adapter will send, keyed by the tool-input names a caller
 * would re-supply. Built from the params rather than the raw input, so server-resolved and
 * canonicalized values are reported as they were actually sent. USGS-only filters are left
 * out of an EMSC echo because that adapter never forwards them — `ignoredUsgsFilters` names
 * them instead. Each tool adds its own non-filter keys (source, limit, offset, order_by).
 */
export function filterQueryEcho(params: EarthquakeQueryParams, source: 'usgs' | 'emsc') {
  const isUsgs = source !== 'emsc';
  return {
    ...(params.startTime != null ? { start_time: params.startTime } : {}),
    ...(params.endTime != null ? { end_time: params.endTime } : {}),
    ...(params.updatedAfter != null ? { updated_after: params.updatedAfter } : {}),
    ...(params.minMagnitude != null ? { min_magnitude: params.minMagnitude } : {}),
    ...(params.maxMagnitude != null ? { max_magnitude: params.maxMagnitude } : {}),
    ...(params.latitude != null ? { latitude: params.latitude } : {}),
    ...(params.longitude != null ? { longitude: params.longitude } : {}),
    ...(params.radiusKm != null ? { radius_km: params.radiusKm } : {}),
    ...(params.minLatitude != null ? { min_latitude: params.minLatitude } : {}),
    ...(params.maxLatitude != null ? { max_latitude: params.maxLatitude } : {}),
    ...(params.minLongitude != null ? { min_longitude: params.minLongitude } : {}),
    ...(params.maxLongitude != null ? { max_longitude: params.maxLongitude } : {}),
    ...(params.minDepthKm != null ? { min_depth_km: params.minDepthKm } : {}),
    ...(params.maxDepthKm != null ? { max_depth_km: params.maxDepthKm } : {}),
    ...(isUsgs && params.alertLevel != null ? { alert_level: params.alertLevel } : {}),
    ...(isUsgs && params.minFelt != null ? { min_felt: params.minFelt } : {}),
    ...(isUsgs && params.minSignificance != null
      ? { min_significance: params.minSignificance }
      : {}),
    ...(isUsgs && params.minMmi != null ? { min_mmi: params.minMmi } : {}),
    ...(isUsgs && params.minCdi != null ? { min_cdi: params.minCdi } : {}),
    ...(isUsgs && params.eventType != null ? { event_type: params.eventType } : {}),
    ...(params.magnitudeType != null ? { magnitude_type: params.magnitudeType } : {}),
    ...(isUsgs && params.productType != null ? { product_type: params.productType } : {}),
    ...(isUsgs && params.reviewStatus != null ? { review_status: params.reviewStatus } : {}),
  };
}

/**
 * @fileoverview Projects the selected `losspager` product's JSON content files — the
 * USGS PAGER loss and exposure estimates — into the `pager` include group.
 * @module services/usgs/pager-estimates
 */

import { z } from '@cyanheads/mcp-ts-core';
import { maybe, num, productUpdateTimeIso } from './product-fields.js';
import type {
  PagerEstimates,
  PagerVersionSummary,
  UsgsLossPagerProperties,
  UsgsProduct,
} from './types.js';

/**
 * The `losspager` content files the group reads. Every product that publishes them
 * lists them under `json/`; root-level copies appear only on recent products, and
 * products older than the JSON files list none of the three.
 */
export const PAGER_FILES = {
  alerts: 'json/alerts.json',
  exposures: 'json/exposures.json',
  comments: 'json/comments.json',
} as const;

/**
 * One alert of `alerts.json`; `type`, `units`, `gvalue`, and `summary` are ignored.
 * Bracket bounds are numeric strings upstream. The level and colors are labels a
 * bracket can do without, so they may be absent; bounds and probabilities are the
 * estimate itself, and a file without them fails the group.
 */
const RawAlertSchema = z.object({
  level: z.string().nullish(),
  bins: z.array(
    z.object({
      color: z.string().nullish(),
      min: z.string(),
      max: z.string(),
      probability: z.number(),
    }),
  ),
});

const RawAlertsSchema = z.object({ fatality: RawAlertSchema, economic: RawAlertSchema });

/** `population_exposure` of `exposures.json`; `maximum_border_mmi` and `economic_exposure` are ignored. */
const RawExposuresSchema = z.object({
  population_exposure: z.object({
    mmi: z.array(z.number()),
    aggregated_exposure: z.array(z.number()),
    country_exposures: z.array(
      z.object({ country_code: z.string(), exposure: z.array(z.number()) }),
    ),
  }),
});

/** Preserve impact wording. The regional comments can be absent or whitespace-only. */
const RawCommentsSchema = z.object({
  impact1: z.string().nullish(),
  impact2: z.string().nullish(),
  struct_comment: z.string().trim().nullish(),
  historical_comment: z.string().trim().nullish(),
  secondary_comment: z.string().trim().nullish(),
});

// PAGER's country table assigns its own codes to US seismic regions and unassigned areas.
const countryNames = new Map([
  ['XF', 'California'],
  ['EU', 'Central/Eastern United States'],
  ['WU', 'Western United States'],
  ['UK', 'Areas assigned to no country'],
]);

/** A bracket bound as a number; an unparseable one fails the group. */
function bound(value: string): number {
  const parsed = num(value);
  if (parsed === undefined) throw new Error('A PAGER bracket bound is not a number.');
  return parsed;
}

function projectAlert(alert: z.infer<typeof RawAlertSchema>): PagerEstimates['fatality'] {
  return {
    ...maybe('level', alert.level ?? undefined),
    bins: alert.bins.map((bin) => ({
      min: bound(bin.min),
      max: bound(bin.max),
      ...maybe('color', bin.color ?? undefined),
      probability: bin.probability,
    })),
  };
}

/** Nonblank trimmed `properties.alertlevel` on a `losspager` product. */
export function productAlertLevel(
  product: UsgsProduct<UsgsLossPagerProperties> | undefined,
): string | undefined {
  const raw = product?.properties?.alertlevel?.trim();
  return raw && raw.length > 0 ? raw : undefined;
}

/**
 * Filter out `DELETE` `losspager` entries and sort chronologically by `updateTime`
 * ascending. Entries missing a finite `updateTime` sort last in upstream order.
 */
export function sortPagerProducts(
  products: readonly UsgsProduct<UsgsLossPagerProperties>[] | undefined,
): UsgsProduct<UsgsLossPagerProperties>[] {
  const live = (products ?? []).filter(
    (product) => product.status?.trim().toUpperCase() !== 'DELETE',
  );
  return live.toSorted((a, b) => {
    const aTime =
      typeof a.updateTime === 'number' && Number.isFinite(a.updateTime) ? a.updateTime : undefined;
    const bTime =
      typeof b.updateTime === 'number' && Number.isFinite(b.updateTime) ? b.updateTime : undefined;
    if (aTime === undefined && bTime === undefined) return 0;
    if (aTime === undefined) return 1;
    if (bTime === undefined) return -1;
    return aTime - bTime;
  });
}

/** Earliest live `losspager` product with a nonblank alert level other than `"pending"`. */
export function selectFirstPublishedPager(
  sortedProducts: readonly UsgsProduct<UsgsLossPagerProperties>[],
): UsgsProduct<UsgsLossPagerProperties> | undefined {
  return sortedProducts.find((product) => {
    const level = productAlertLevel(product);
    return level !== undefined && level.toLowerCase() !== 'pending';
  });
}

/** Project sorted live `losspager` products into chronological version summaries. */
export function projectPagerVersions(
  sortedProducts: readonly UsgsProduct<UsgsLossPagerProperties>[],
): PagerVersionSummary[] {
  return sortedProducts.map((product) => ({
    ...maybe('version_updated', productUpdateTimeIso(product.updateTime)),
    ...maybe('alert_level', productAlertLevel(product)),
  }));
}

/**
 * Parse the PAGER content files into both alerts with every bracket, the impact
 * statements, regional context, and every exposure row. `comments` is the text of
 * `json/comments.json` when the product lists it. Throws when a file is not JSON or
 * lacks a field the projection requires.
 */
export function projectPagerEstimates(
  files: {
    alerts: string;
    exposures: string;
    comments?: string | undefined;
  },
  meta?: {
    alertLevel?: string | undefined;
    versionUpdated?: string | undefined;
  },
): PagerEstimates {
  const alerts = RawAlertsSchema.parse(JSON.parse(files.alerts));
  const exposure = RawExposuresSchema.parse(JSON.parse(files.exposures)).population_exposure;
  const comments =
    files.comments === undefined ? undefined : RawCommentsSchema.parse(JSON.parse(files.comments));
  const impact = [comments?.impact1, comments?.impact2].filter(
    (statement): statement is string => statement != null && statement.trim().length > 0,
  );
  const context = {
    ...maybe('building_vulnerability', comments?.struct_comment || undefined),
    ...maybe('past_earthquake', comments?.historical_comment || undefined),
    ...maybe('secondary_hazards', comments?.secondary_comment || undefined),
  };
  return {
    ...maybe('version_updated', meta?.versionUpdated),
    ...maybe('alert_level', meta?.alertLevel),
    fatality: projectAlert(alerts.fatality),
    economic: projectAlert(alerts.economic),
    ...maybe('impact', impact.length > 0 ? impact : undefined),
    ...maybe('context', Object.keys(context).length > 0 ? context : undefined),
    exposure: {
      mmi: exposure.mmi,
      population: exposure.aggregated_exposure,
      countries: exposure.country_exposures.map((row) => ({
        country_code: row.country_code,
        ...maybe('country_name', countryNames.get(row.country_code)),
        population: row.exposure,
      })),
    },
  };
}

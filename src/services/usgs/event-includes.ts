/**
 * @fileoverview Resolves opt-in event groups from USGS products and their content files.
 * @module services/usgs/event-includes
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { isCancellation } from '../upstream-call.js';
import { projectAftershockForecast } from './aftershock-forecast.js';
import { projectCityShaking } from './city-shaking.js';
import { DYFI_PLACES_FILE, projectDyfiPlaces } from './dyfi-places.js';
import { projectMomentTensors } from './moment-tensor.js';
import {
  PAGER_FILES,
  productAlertLevel,
  projectPagerEstimates,
  projectPagerVersions,
  selectFirstPublishedPager,
  sortPagerProducts,
} from './pager-estimates.js';
import { maybe, num, productUpdateTimeIso } from './product-fields.js';
import { parsePhaseData, projectArrivals, projectMagnitudes } from './quakeml.js';
import { projectShakeAlert, shakeAlertMetadata } from './shake-alert.js';
import { projectTexts } from './text-products.js';
import {
  type AftershockForecast,
  type AftershockForecastRevision,
  EVENT_INCLUDE_GROUPS,
  type EventIncludeGroup,
  type EventIncludes,
  type EventOrigin,
  type ForecastVersion,
  type PagerEstimates,
  type PagerVersion,
  type PagerVersionSummary,
  type UnavailableInclude,
  type UsgsLossPagerProperties,
  type UsgsOriginProperties,
  type UsgsProduct,
} from './types.js';

/** Fetches one product content file as text; throws on any failure. */
type ProductTextFetcher = (url: string) => Promise<string>;

/** Fetches the `includesuperseded=true` products map for the resolved event. */
type SupersededProductsFetcher = () => Promise<
  Record<string, UsgsProduct[] | undefined> | undefined
>;

/** Version selectors and shared lookup budget for the include groups. */
interface LoadEventIncludesOptions {
  deadline: number;
  fetchSupersededProducts: SupersededProductsFetcher;
  forecastVersion?: ForecastVersion;
  pagerVersion?: PagerVersion;
}

type ForecastOutcome =
  | { kind: 'forecast'; forecast: AftershockForecast }
  | { kind: 'history'; revisions: AftershockForecastRevision[] }
  | { kind: 'not_published' }
  | { kind: 'fetch_failed' };

type PagerOutcome =
  | { kind: 'estimates'; pager: PagerEstimates }
  | { kind: 'versions'; versions: PagerVersionSummary[] }
  | { kind: 'not_published' }
  | { kind: 'fetch_failed' };

/** The value of a settled download; a rejected one rethrows its reason. */
function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === 'rejected') throw result.reason;
  return result.value;
}

function pagerFileUrls(
  product: UsgsProduct<UsgsLossPagerProperties> | undefined,
): { alerts: string; exposures: string; comments: string | undefined } | undefined {
  const contents = product?.contents;
  const alerts = contents?.[PAGER_FILES.alerts]?.url;
  const exposures = contents?.[PAGER_FILES.exposures]?.url;
  if (alerts == null || exposures == null) return;
  return { alerts, exposures, comments: contents?.[PAGER_FILES.comments]?.url };
}

function pagerMeta(product: UsgsProduct<UsgsLossPagerProperties> | undefined) {
  return {
    versionUpdated: productUpdateTimeIso(product?.updateTime),
    alertLevel: productAlertLevel(product),
  };
}

/**
 * Download the PAGER files concurrently and project them. Every download settles
 * before the group does, so a failed file leaves no request running; any failure
 * fails the whole group.
 */
async function loadPager(
  urls: { alerts: string; exposures: string; comments: string | undefined },
  meta: { alertLevel?: string | undefined; versionUpdated?: string | undefined },
  fetchText: ProductTextFetcher,
): Promise<PagerEstimates> {
  const [alerts, exposures, comments] = await Promise.allSettled([
    fetchText(urls.alerts),
    fetchText(urls.exposures),
    urls.comments === undefined ? undefined : fetchText(urls.comments),
  ]);
  return projectPagerEstimates(
    {
      alerts: settledValue(alerts),
      exposures: settledValue(exposures),
      comments: settledValue(comments),
    },
    meta,
  );
}

/** Resolve the `pager` include group according to the requested `pagerVersion`. */
async function resolvePagerInclude(
  products: Record<string, UsgsProduct[] | undefined> | undefined,
  pagerVersion: PagerVersion,
  fetchText: ProductTextFetcher,
  fetchSupersededProducts: SupersededProductsFetcher,
  ctx: Context,
): Promise<PagerOutcome> {
  if (pagerVersion === 'latest') {
    const product = products?.losspager?.[0] as UsgsProduct<UsgsLossPagerProperties> | undefined;
    const urls = pagerFileUrls(product);
    if (!urls) return { kind: 'not_published' };
    const pager = await settle(
      () => loadPager(urls, pagerMeta(product), fetchText),
      'PAGER loss estimates',
      ctx,
    );
    return pager === undefined ? { kind: 'fetch_failed' } : { kind: 'estimates', pager };
  }

  if (!products?.losspager?.length) return { kind: 'not_published' };
  const outcome = await settle(
    async (): Promise<PagerOutcome> => {
      const supersededProducts = await fetchSupersededProducts();
      const sorted = sortPagerProducts(
        supersededProducts?.losspager as UsgsProduct<UsgsLossPagerProperties>[] | undefined,
      );
      if (pagerVersion === 'all') {
        return sorted.length === 0
          ? { kind: 'not_published' }
          : { kind: 'versions', versions: projectPagerVersions(sorted) };
      }
      const target = selectFirstPublishedPager(sorted);
      const urls = pagerFileUrls(target);
      if (!urls) return { kind: 'not_published' };
      const pager = await loadPager(urls, pagerMeta(target), fetchText);
      return { kind: 'estimates', pager };
    },
    'PAGER loss estimates',
    ctx,
  );
  return outcome ?? { kind: 'fetch_failed' };
}

/** Requested groups deduplicated, in the canonical order responses report them. */
export function normalizeIncludeGroups(
  requested: readonly EventIncludeGroup[] | undefined,
): EventIncludeGroup[] {
  return EVENT_INCLUDE_GROUPS.filter((group) => requested?.includes(group));
}

type LocationQualityKey = 'minimum-distance' | 'horizontal-error' | 'vertical-error';

/**
 * What `at` (the tsunami warning centers) publishes where it computed no location quality:
 * a nearest-station distance of 0 (`0E+61`, `0`, `0.0`) or 0.01616968°, and errors of 0.
 * Every other network's zeros are measurements.
 */
const AT_PLACEHOLDERS: Readonly<Record<LocationQualityKey, readonly number[]>> = {
  'minimum-distance': [0, 0.01616968],
  'horizontal-error': [0],
  'vertical-error': [0],
};

/**
 * An origin product's nearest-station distance or location error, or undefined when it is
 * unpublished or an `at` placeholder. The `origins` rows and `detail.origin` both read it.
 */
export function originLocationQuality(
  product: UsgsProduct<UsgsOriginProperties>,
  key: LocationQualityKey,
): number | undefined {
  const value = num(product.properties?.[key]);
  return product.source === 'at' && value !== undefined && AT_PLACEHOLDERS[key].includes(value)
    ? undefined
    : value;
}

/** One `origin` product's properties; the first product is the one USGS prefers. */
function projectOrigin(product: UsgsProduct<UsgsOriginProperties>, index: number): EventOrigin {
  const p = product.properties;
  const network = typeof p?.eventsource === 'string' ? p.eventsource.trim() : undefined;
  const code = typeof p?.eventsourcecode === 'string' ? p.eventsourcecode.trim() : undefined;
  return {
    ...maybe('source', product.source),
    ...maybe('event_id', network && code ? `${network}${code}` : undefined),
    is_preferred: index === 0,
    ...maybe('time', p?.eventtime),
    ...maybe('latitude', num(p?.latitude)),
    ...maybe('longitude', num(p?.longitude)),
    ...maybe('depth_km', num(p?.depth)),
    ...maybe('depth_type', p?.['depth-type']),
    ...maybe('magnitude', num(p?.magnitude)),
    ...maybe('magnitude_type', p?.['magnitude-type']),
    ...maybe('magnitude_error', num(p?.['magnitude-error'])),
    ...maybe('review_status', p?.['review-status']),
    ...maybe('evaluation_status', p?.['evaluation-status']),
    ...maybe('num_stations_used', num(p?.['num-stations-used'])),
    ...maybe('num_phases_used', num(p?.['num-phases-used'])),
    ...maybe('azimuthal_gap_deg', num(p?.['azimuthal-gap'])),
    ...maybe('standard_error_s', num(p?.['standard-error'])),
    ...maybe('minimum_distance_deg', originLocationQuality(product, 'minimum-distance')),
    ...maybe('horizontal_error_km', originLocationQuality(product, 'horizontal-error')),
    ...maybe('depth_error_km', originLocationQuality(product, 'vertical-error')),
  };
}

/** Run a product fetch-and-parse; a failure degrades to `undefined`, a cancellation rethrows. */
async function settle<T>(
  task: () => Promise<T>,
  label: string,
  ctx: Context,
): Promise<T | undefined> {
  try {
    return await task();
  } catch (err) {
    if (isCancellation(err, ctx)) throw err;
    ctx.log.warning(`${label} unavailable — reporting its include groups as fetch_failed`, {
      error: err instanceof Error ? err.message : String(err),
    });
    return;
  }
}

async function resolveForecastInclude(
  products: Record<string, UsgsProduct[] | undefined> | undefined,
  fetchText: ProductTextFetcher,
  ctx: Context,
  { deadline, forecastVersion, fetchSupersededProducts }: LoadEventIncludesOptions,
): Promise<ForecastOutcome> {
  const readForecast = (url: string) =>
    settle(async () => projectAftershockForecast(await fetchText(url)), 'Aftershock forecast', ctx);
  const forecastUrl = (product: UsgsProduct | undefined) =>
    product?.contents?.['forecast.json']?.url;
  const readSingle = async (product: UsgsProduct | undefined): Promise<ForecastOutcome> => {
    const url = forecastUrl(product);
    if (url == null) return { kind: 'not_published' };
    const forecast = await readForecast(url);
    return forecast ? { kind: 'forecast', forecast } : { kind: 'fetch_failed' };
  };

  if (forecastVersion === undefined || forecastVersion === 'latest') {
    return readSingle(products?.oaf?.[0]);
  }
  if (!products?.oaf?.length) return { kind: 'not_published' };

  const versions = await settle(
    async () => {
      const history = (await fetchSupersededProducts())?.oaf;
      // The preferred event listed a forecast. A missing history cannot establish its absence.
      if (!history?.length) return;
      return history
        .filter((product) => product.status?.trim().toUpperCase() !== 'DELETE')
        .map((product) => {
          const versionUpdated = productUpdateTimeIso(product.updateTime);
          return {
            product,
            versionUpdated,
            sortTime: versionUpdated === undefined ? Infinity : Date.parse(versionUpdated),
          };
        })
        .sort((a, b) => a.sortTime - b.sortTime);
    },
    'Aftershock forecast history',
    ctx,
  );
  if (versions === undefined) return { kind: 'fetch_failed' };
  if (versions.length === 0) return { kind: 'not_published' };
  if (forecastVersion === 'first') {
    // An undated revision may precede every dated one.
    if (versions.some((version) => version.versionUpdated === undefined))
      return { kind: 'fetch_failed' };
    return readSingle(versions[0]?.product);
  }

  const revisions = versions.map<AftershockForecastRevision>(({ versionUpdated }) => ({
    ...maybe('version_updated', versionUpdated),
    reason: 'fetch_failed',
  }));
  const queue = versions.entries();
  const download = async () => {
    while (Date.now() < deadline && !ctx.signal?.aborted) {
      const next = queue.next();
      if (next.done) return;
      const [index, { product, versionUpdated }] = next.value;
      const url = forecastUrl(product);
      if (url == null) continue;
      const forecast = await readForecast(url);
      if (forecast && Date.now() < deadline) {
        revisions[index] = { ...forecast, ...maybe('version_updated', versionUpdated) };
      }
    }
  };
  const workers = await Promise.allSettled(
    Array.from({ length: Math.min(4, versions.length) }, download),
  );
  for (const worker of workers) settledValue(worker);
  ctx.signal?.throwIfAborted();
  return { kind: 'history', revisions };
}

/** Run a synchronous projection; a throw degrades to `undefined`. */
function attempt<T>(project: () => T, label: string, ctx: Context): T | undefined {
  try {
    return project();
  } catch (err) {
    ctx.log.warning(`${label} did not project — reporting it as fetch_failed`, {
      error: err instanceof Error ? err.message : String(err),
    });
    return;
  }
}

/**
 * Resolve the requested groups against an event's products. `origins` and
 * `moment_tensors` read the response already fetched; `magnitudes` and `arrivals`
 * share one fetch of the preferred `phase-data` product's `quakeml.xml`;
 * `aftershock_forecast` fetches the requested `oaf` versions' `forecast.json`; `pager`
 * fetches the requested `losspager` version's JSON files (or chronological version
 * timeline via `includesuperseded=true` for `first`/`all`); `dyfi_places` fetches the
 * preferred `dyfi` product's `cdi_zip.txt`; `summary` reads the text every `general-text`
 * product carries inline, with no request, and is `not_published` when none carries any.
 * `city_shaking` always reads the preferred PAGER cities. `shake_alert` reads the
 * summary or, for a missed message without one, the product metadata alone.
 * Independent groups run concurrently; forecast history caps its downloads at four.
 * A group whose product the event lacks — for `pager`, a product that lists no alerts or
 * no exposures file — is `not_published` with no request; a failed fetch or projection is
 * `fetch_failed`. Cancellation propagates.
 */
export async function loadEventIncludes(
  groups: readonly EventIncludeGroup[],
  products: Record<string, UsgsProduct[] | undefined> | undefined,
  fetchText: ProductTextFetcher,
  ctx: Context,
  options: LoadEventIncludesOptions,
): Promise<EventIncludes> {
  const wants = (group: EventIncludeGroup) => groups.includes(group);
  const unavailable = new Map<EventIncludeGroup, UnavailableInclude['reason']>();
  const includes: EventIncludes = {};
  const pagerVersion = options.pagerVersion ?? 'latest';

  const phaseGroups = groups.filter((g) => g === 'magnitudes' || g === 'arrivals');
  const phaseUrl = products?.['phase-data']?.[0]?.contents?.['quakeml.xml']?.url;
  const alert = products?.['shake-alert']?.[0];
  const summaryFile = 'summary.json';

  async function singleFile<T>(
    group: EventIncludeGroup,
    product: UsgsProduct | undefined,
    file: string,
    project: (text: string, product: UsgsProduct) => T,
  ) {
    if (!wants(group)) return;
    const url = product?.contents?.[file]?.url;
    if (!product || url == null) {
      unavailable.set(group, 'not_published');
      return;
    }
    const value = await settle(async () => project(await fetchText(url), product), group, ctx);
    if (value === undefined) unavailable.set(group, 'fetch_failed');
    return value;
  }

  const [phaseEvent, forecastOutcome, pagerOutcome, dyfiPlaces, cities, shakeAlert] =
    await Promise.all([
      phaseGroups.length > 0 && phaseUrl != null
        ? settle(async () => parsePhaseData(await fetchText(phaseUrl)), 'Phase-data QuakeML', ctx)
        : undefined,
      wants('aftershock_forecast')
        ? resolveForecastInclude(products, fetchText, ctx, options)
        : undefined,
      wants('pager')
        ? resolvePagerInclude(
            products,
            pagerVersion,
            fetchText,
            options.fetchSupersededProducts,
            ctx,
          )
        : undefined,
      singleFile('dyfi_places', products?.dyfi?.[0], DYFI_PLACES_FILE, projectDyfiPlaces),
      singleFile('city_shaking', products?.losspager?.[0], 'json/cities.json', projectCityShaking),
      wants('shake_alert') &&
      alert?.status?.trim().toUpperCase() === 'MISSED' &&
      alert.contents?.[summaryFile]?.url == null
        ? shakeAlertMetadata(alert)
        : singleFile('shake_alert', alert, summaryFile, projectShakeAlert),
    ]);

  if (wants('origins')) {
    const origins = (products?.origin ?? []).map((product, index) =>
      projectOrigin(product as UsgsProduct<UsgsOriginProperties>, index),
    );
    if (origins.length > 0) includes.origins = origins;
    else unavailable.set('origins', 'not_published');
  }

  if (wants('moment_tensors')) {
    const tensors = projectMomentTensors(products);
    if (tensors.length > 0) includes.moment_tensors = tensors;
    else unavailable.set('moment_tensors', 'not_published');
  }

  if (phaseUrl == null) {
    for (const group of phaseGroups) unavailable.set(group, 'not_published');
  } else {
    if (wants('magnitudes')) {
      const magnitudes =
        phaseEvent && attempt(() => projectMagnitudes(phaseEvent), 'Magnitudes', ctx);
      if (magnitudes) includes.magnitudes = magnitudes;
      else unavailable.set('magnitudes', 'fetch_failed');
    }
    if (wants('arrivals')) {
      const arrivals = phaseEvent && attempt(() => projectArrivals(phaseEvent), 'Arrivals', ctx);
      if (arrivals) includes.arrivals = arrivals;
      else unavailable.set('arrivals', 'fetch_failed');
    }
  }

  if (forecastOutcome !== undefined) {
    switch (forecastOutcome.kind) {
      case 'forecast':
        includes.aftershock_forecast = forecastOutcome.forecast;
        break;
      case 'history':
        includes.aftershock_forecasts = forecastOutcome.revisions;
        break;
      case 'not_published':
      case 'fetch_failed':
        unavailable.set('aftershock_forecast', forecastOutcome.kind);
        break;
    }
  }

  if (pagerOutcome !== undefined) {
    switch (pagerOutcome.kind) {
      case 'estimates':
        includes.pager = pagerOutcome.pager;
        break;
      case 'versions':
        includes.pager_versions = pagerOutcome.versions;
        break;
      case 'not_published':
      case 'fetch_failed':
        unavailable.set('pager', pagerOutcome.kind);
        break;
    }
  }

  if (dyfiPlaces) includes.dyfi_places = dyfiPlaces;

  if (wants('summary')) {
    const summary = projectTexts(products?.['general-text']);
    if (summary.length > 0) includes.summary = summary;
    else unavailable.set('summary', 'not_published');
  }

  if (cities) includes.city_shaking = cities;
  if (shakeAlert) includes.shake_alert = shakeAlert;

  if (unavailable.size > 0) {
    includes.unavailable_includes = EVENT_INCLUDE_GROUPS.flatMap((group) => {
      const reason = unavailable.get(group);
      return reason === undefined ? [] : [{ group, reason }];
    });
  }
  return includes;
}

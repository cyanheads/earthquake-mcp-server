/**
 * @fileoverview USGS Earthquake Hazards Program API client — real-time feeds and FDSN event queries.
 * @module services/usgs/usgs-service
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import {
  JsonRpcErrorCode,
  McpError,
  notFound,
  serviceUnavailable,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { fetchWithTimeout, withRetry } from '@cyanheads/mcp-ts-core/utils';
import { fetchOriginTimes, MAX_ORIGINS } from '../origin-times.js';
import {
  CALL_DEADLINE_MS,
  HTML_BODY,
  isCancellation,
  isJsonObject,
  isPointFeature,
  isTransientUpstream,
  makeReqCtx,
  malformedResponse,
  parseJsonBody,
  readResponseText,
  withTimeoutExpansion,
} from '../upstream-call.js';
import { deletedEventError } from './deleted-event.js';
import { parseEventId } from './event-id.js';
import {
  loadEventIncludes,
  normalizeIncludeGroups,
  originLocationQuality,
} from './event-includes.js';
import { projectMomentTensor } from './moment-tensor.js';
import { CatalogCircle, maybe, nonBlank, num, productUpdateTimeIso } from './product-fields.js';
import { shakeMapMaxima } from './shakemap-maxima.js';
import { projectObservedImpact, projectTexts } from './text-products.js';
import type {
  EarthquakeEvent,
  EarthquakeEventDetail,
  EarthquakeQueryParams,
  EventIncludeGroup,
  EventIncludes,
  EventLink,
  EventSequence,
  ForecastVersion,
  GroundFailureHazardEstimate,
  PagerVersion,
  UsgsCountResponse,
  UsgsDyfiProperties,
  UsgsFeature,
  UsgsFeatureCollection,
  UsgsFiniteFaultProperties,
  UsgsGroundFailureProperties,
  UsgsLossPagerProperties,
  UsgsOriginProperties,
  UsgsProduct,
  UsgsShakeMapProperties,
  UsgsVocabulary,
} from './types.js';
import { SLIP_CUTOFF_UTC } from './types.js';

/**
 * Top-level shapes of the documents USGS answers with. Each guard checks what its caller
 * reads next; the features inside a collection are checked as they are normalized.
 */
const isFeatureCollection = (value: unknown): value is UsgsFeatureCollection =>
  isJsonObject(value) && Array.isArray(value.features);
const isFeed = (value: unknown): value is UsgsFeatureCollection =>
  isFeatureCollection(value) && isJsonObject(value.metadata);
const isCountResponse = (value: unknown): value is UsgsCountResponse =>
  isJsonObject(value) && typeof value.count === 'number';
const isEventDocument = (value: unknown): value is UsgsFeature | UsgsFeatureCollection =>
  isJsonObject(value);

/** The three lists `application.json` must carry; its other keys go unread. */
const VocabularySchema = z.object({
  eventtypes: z.array(z.string()),
  magnitudetypes: z.array(z.string()),
  producttypes: z.array(z.string()),
});
const isVocabulary = (value: unknown): value is UsgsVocabulary =>
  VocabularySchema.safeParse(value).success;

/**
 * How long one parsed vocabulary serves every caller. USGS regenerates the document per
 * request (its `max-age=60` says nothing about how often the lists change), and the lists
 * covered every type in sampled catalog pages; a value USGS adds is named unlisted on a zero
 * result for at most this long, while it is still sent.
 */
const VOCABULARY_TTL_MS = 86_400_000;

/** A record the normalizer can read. USGS publishes a null depth for many historical events. Collection entries reach the normalizer unchecked. */
const isFeature = (value: unknown): value is UsgsFeature => isPointFeature(value);

/**
 * Convert a USGS epoch-millisecond timestamp to an ISO 8601 string. USGS publishes every
 * timestamp this reads, so a missing one means its format changed: the response fails as
 * malformed rather than reporting a time USGS never gave.
 */
function epochMsToIso(ms: unknown): string {
  if (typeof ms !== 'number') throw malformedResponse('USGS');
  return new Date(ms).toISOString();
}

/** Keep published finite JSON measurements, including zero. */
function measurement(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * Normalize a USGS GeoJSON feature to the shared EarthquakeEvent domain type. A record that
 * is not a readable feature, or lacks the ID USGS puts on every record, fails the response
 * as malformed.
 */
function normalizeUsgsFeature(f: UsgsFeature): EarthquakeEvent {
  if (!isFeature(f) || typeof f.id !== 'string') throw malformedResponse('USGS');
  const p = f.properties;
  const [lon, lat, depth] = f.geometry.coordinates;

  // USGS defines these three; an absent or other value stays unknown, as EMSC's does.
  const status =
    p.status === 'automatic' || p.status === 'reviewed' || p.status === 'deleted' ? p.status : null;

  const rawAlert = p.alert;
  const alert: 'green' | 'yellow' | 'orange' | 'red' | null =
    rawAlert === 'green' || rawAlert === 'yellow' || rawAlert === 'orange' || rawAlert === 'red'
      ? rawAlert
      : null;

  // `ids` is comma-wrapped (",ci38457511,us70004bn0,") and lists the canonical ID
  // among the others, not always first; every other entry is an ID USGS also
  // answers for this event.
  const associatedIds = p.ids?.split(',').filter((entry) => entry !== '' && entry !== f.id) ?? [];
  const productTypes =
    typeof p.types === 'string'
      ? p.types
          .split(',')
          .map((name) => name.trim())
          .filter(Boolean)
      : undefined;

  return {
    id: f.id,
    title: p.title ?? `M ${p.mag ?? '?'} - ${p.place ?? 'Unknown location'}`,
    magnitude: p.mag ?? null,
    magnitude_type: p.magType ?? 'unknown',
    time: epochMsToIso(p.time),
    updated: epochMsToIso(p.updated),
    place: p.place ?? 'Unknown location',
    latitude: lat,
    longitude: lon,
    depth_km: depth,
    felt: p.felt ?? null,
    cdi: p.cdi ?? null,
    // `mmi` is the ShakeMap's `maxmmi`, the strongest intensity it modeled on land. USGS
    // publishes 0 when no land cell has one (`maxmmi` "nan"), even when offshore cells do;
    // the Modified Mercalli scale starts at I, so 0 is no intensity on land at all.
    mmi: p.mmi === 0 ? null : (p.mmi ?? null),
    alert,
    tsunami: p.tsunami ?? null,
    significance: p.sig ?? null,
    status,
    // USGS `net` is the contributor considered the preferred source for the
    // event — the same provenance EMSC reports as `auth`. USGS publishes no
    // catalog identifier on event records, so source_catalog stays absent.
    ...(p.net ? { auth: p.net } : {}),
    // USGS labels non-tectonic records the same way it labels earthquakes, so the
    // classification travels with every event rather than only the unusual ones.
    ...(p.type ? { event_type: p.type } : {}),
    ...(p.url ? { event_url: p.url } : {}),
    ...(p.detail ? { detail_url: p.detail } : {}),
    ...(associatedIds.length > 0 ? { associated_ids: associatedIds } : {}),
    ...maybe('azimuthal_gap_deg', measurement(p.gap)),
    ...maybe('num_stations_used', measurement(p.nst)),
    ...maybe('minimum_distance_deg', measurement(p.dmin)),
    ...maybe('standard_error_s', measurement(p.rms)),
    ...(productTypes?.length ? { product_types: productTypes } : {}),
  };
}

/**
 * URL of the first content file whose key ends with one of the given suffixes.
 * Some filenames are prefixed with the event ID (DYFI), so keys are matched by
 * suffix rather than looked up whole.
 */
function contentUrl(
  product: UsgsProduct<unknown> | undefined,
  ...suffixes: string[]
): string | undefined {
  const contents = product?.contents;
  if (!contents) return;
  for (const suffix of suffixes) {
    const key = Object.keys(contents).find((name) => name.endsWith(suffix));
    const url = key != null ? contents[key]?.url : undefined;
    if (url != null) return url;
  }
  return;
}

/** Keep a projected product group only when at least one of its fields survived. */
function group<T extends object>(fields: T): T | undefined {
  return Object.keys(fields).length > 0 ? fields : undefined;
}

/**
 * Parse an upstream `"low, high"` 1-std interval string into a finite 2-tuple.
 * Absent, blank, `"None"` (USGS's zero-exposure placeholder), wrong segment counts,
 * or non-finite values yield undefined.
 */
function numPair(value: string | undefined): [number, number] | undefined {
  if (value == null) return;
  const parts = value.split(',');
  if (parts.length !== 2) return;
  const low = num(parts[0]);
  const high = num(parts[1]);
  if (low === undefined || high === undefined) return;
  return [low, high];
}

const ProductTimeSchema = z.iso.datetime({ offset: true });

/** Convert a product's ISO timestamp with its reported offset to UTC. */
function productTimeIso(value: unknown): string | undefined {
  const parsed = ProductTimeSchema.safeParse(value);
  return parsed.success ? productUpdateTimeIso(Date.parse(parsed.data)) : undefined;
}

/** A sequence can outlive the forecast or have no forecast at all. */
function projectSequence(product: UsgsProduct | undefined): EventSequence | undefined {
  if (!product) return;
  const props = product.properties;
  const region =
    props?.['region-type'] === 'circle'
      ? CatalogCircle.safeParse({
          latitude: num(props['circle-latitude']),
          longitude: num(props['circle-longitude']),
          radius_km: num(props['circle-radiuskm']),
        }).data
      : undefined;
  return group({
    ...maybe('type', nonBlank(props?.['sequence-type'])),
    ...maybe('start', productTimeIso(props?.starttime)),
    ...maybe('end', productTimeIso(props?.endtime)),
    ...maybe('region', region),
    ...maybe('review_status', nonBlank(props?.['review-status'])),
    ...maybe('version_updated', productUpdateTimeIso(product.updateTime)),
  });
}

/** Keep each eligible destination as published, without resolving or fetching it. */
function projectEventLinks(
  products: Record<string, UsgsProduct[] | undefined>,
): EventLink[] | undefined {
  const links: EventLink[] = [];
  for (const type of ['impact-link', 'general-link']) {
    for (const product of products[type] ?? []) {
      const text = nonBlank(product.properties?.text);
      const url = nonBlank(product.properties?.url);
      if (
        !text ||
        !url ||
        /[\r\n\0]/.test(url) ||
        !/^https?:\/\/[^/\\\s]/i.test(url) ||
        !URL.canParse(url)
      )
        continue;
      links.push({
        text,
        url,
        ...maybe('source', nonBlank(product.source)),
        ...maybe('version_updated', productUpdateTimeIso(product.updateTime)),
      });
    }
  }
  return links.length ? links : undefined;
}

/** Read a nonnegative integer product revision. */
function productRevision(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) return;
  const revision = Number(value);
  return Number.isSafeInteger(revision) ? revision : undefined;
}

const RuptureWarningSchema = z.stringbool({ truthy: ['true'], falsy: ['false'] });

/** Project one ground-failure hazard's aggregate hazard and population estimates. */
function projectGroundFailureHazard(
  props: UsgsGroundFailureProperties | undefined,
  hazard: 'landslide' | 'liquefaction',
): GroundFailureHazardEstimate | undefined {
  if (!props) return;
  return group({
    ...maybe('aggregate_hazard', num(props[`${hazard}-hazard-alert-value`])),
    ...maybe('hazard_alert', nonBlank(props[`${hazard}-hazard-alert-color`])),
    ...maybe('hazard_1std', numPair(props[`${hazard}-hazard-1std`])),
    ...maybe('population', num(props[`${hazard}-population-alert-value`])),
    ...maybe('population_alert', nonBlank(props[`${hazard}-population-alert-color`])),
    ...maybe('population_1std', numPair(props[`${hazard}-population-1std`])),
  });
}

/**
 * Keep USGS numbering through the last indexed field, including gaps. The number of
 * properties bounds both the search and the result. An area alone marks a position
 * even though the projection exposes only angles and dimensions.
 */
function projectSegments(props: UsgsFiniteFaultProperties) {
  const count = num(props.segments);
  if (count === undefined || !Number.isSafeInteger(count) || count < 1) return;

  let last = Math.min(count, Object.keys(props).length);
  while (last > 0) {
    if (
      Object.hasOwn(props, `segment-${last}-strike`) ||
      Object.hasOwn(props, `segment-${last}-dip`) ||
      Object.hasOwn(props, `subfault-${last}-length`) ||
      Object.hasOwn(props, `subfault-${last}-width`) ||
      Object.hasOwn(props, `subfault-${last}-area`)
    )
      break;
    last--;
  }
  if (!last) return;
  return Array.from({ length: last }, (_, index) => {
    const n = index + 1;
    return {
      ...maybe('strike', num(props[`segment-${n}-strike`])),
      ...maybe('dip', num(props[`segment-${n}-dip`])),
      ...maybe('length_km', num(props[`subfault-${n}-length`])),
      ...maybe('width_km', num(props[`subfault-${n}-width`])),
    };
  });
}

const slipCutoffMs = Date.parse(SLIP_CUTOFF_UTC);

/** The model plane is segment 1's inversion grid, larger than the area that slipped. */
function projectFiniteFaultModel(product: UsgsProduct<UsgsFiniteFaultProperties>) {
  const props = product.properties;
  const updated = productUpdateTimeIso(product.updateTime);
  return {
    ...maybe('magnitude', num(props?.['derived-magnitude'])),
    ...maybe('magnitude_type', nonBlank(props?.['derived-magnitude-type'])),
    ...maybe(
      'max_slip_m',
      updated && product.updateTime !== undefined && product.updateTime >= slipCutoffMs
        ? num(props?.['maximum-slip'])
        : undefined,
    ),
    ...maybe('top_depth_km', num(props?.['model-top'])),
    ...maybe('review_status', nonBlank(props?.['review-status'])),
    ...maybe('plane_length_km', num(props?.['model-length'])),
    ...maybe('plane_width_km', num(props?.['model-width'])),
    ...maybe('segments', props ? projectSegments(props) : undefined),
    ...maybe('model_url', contentUrl(product, 'FFM.geojson', 'basic_inversion.param')),
    ...maybe('version_updated', updated),
  };
}

/**
 * Project the `products` blob USGS attaches to a single-event response into flat,
 * named fields. Groups the event does not carry are omitted, never nulled — a bare
 * automatic event usually has only `origin` and `phase-data`. Nothing here costs a
 * second request; every value is already in the response `getEvent` makes.
 */
function projectDetail(
  products: Record<string, UsgsProduct[] | undefined> | undefined,
): EarthquakeEventDetail | undefined {
  if (!products) return;

  const pager = products.losspager?.[0] as UsgsProduct<UsgsLossPagerProperties> | undefined;
  const shakemap = products.shakemap?.[0] as UsgsProduct<UsgsShakeMapProperties> | undefined;
  const dyfi = products.dyfi?.[0] as UsgsProduct<UsgsDyfiProperties> | undefined;
  const [fault, ...otherFaults] = (products['finite-fault'] ??
    []) as UsgsProduct<UsgsFiniteFaultProperties>[];
  const failure = products['ground-failure']?.[0] as
    | UsgsProduct<UsgsGroundFailureProperties>
    | undefined;
  const origin = products.origin?.[0] as UsgsProduct<UsgsOriginProperties> | undefined;
  const failureProps = failure?.properties;
  const originProps = origin?.properties;
  const codeVersion = shakemap?.properties?.['shakemap-code-version'];

  return group({
    ...maybe(
      'losspager',
      group({
        ...maybe('alert_level', pager?.properties?.alertlevel),
        ...maybe('version_updated', productUpdateTimeIso(pager?.updateTime)),
        ...maybe('review_status', nonBlank(pager?.properties?.['review-status'])),
        ...maybe('report_url', contentUrl(pager, 'onepager.pdf')),
      }),
    ),
    ...maybe(
      'shakemap',
      group({
        ...maybe('max_mmi', num(shakemap?.properties?.maxmmi)),
        ...shakeMapMaxima(shakemap),
        ...maybe('code_version', codeVersion),
        ...maybe('version_updated', productUpdateTimeIso(shakemap?.updateTime)),
        ...maybe('version', productRevision(shakemap?.properties?.version)),
        ...maybe(
          'review_status',
          nonBlank(shakemap?.properties?.['review-status']) ??
            nonBlank(shakemap?.properties?.reviewstatus),
        ),
        ...maybe('process_time', productTimeIso(shakemap?.properties?.['process-timestamp'])),
        ...maybe(
          'intensity_map_url',
          contentUrl(shakemap, 'download/intensity.jpg', 'download/intensity.pdf'),
        ),
      }),
    ),
    ...maybe(
      'dyfi',
      group({
        ...maybe('responses', num(dyfi?.properties?.['num-responses'])),
        ...maybe('max_cdi', num(dyfi?.properties?.maxmmi)),
        ...maybe('map_url', contentUrl(dyfi, '_ciim.jpg', '_ciim.pdf')),
        ...maybe('version_updated', productUpdateTimeIso(dyfi?.updateTime)),
      }),
    ),
    ...maybe('moment_tensor', group(projectMomentTensor(products))),
    ...maybe(
      'ground_failure',
      group({
        ...maybe('landslide_alert', failureProps?.['landslide-alert']),
        ...maybe('landslide', projectGroundFailureHazard(failureProps, 'landslide')),
        ...maybe('liquefaction_alert', failureProps?.['liquefaction-alert']),
        ...maybe('liquefaction', projectGroundFailureHazard(failureProps, 'liquefaction')),
        ...maybe('version_updated', productUpdateTimeIso(failure?.updateTime)),
        ...maybe('shakemap_version', productRevision(failureProps?.['shakemap-version'])),
        ...maybe(
          'rupture_warning',
          RuptureWarningSchema.safeParse(failureProps?.['rupture-warning']).data,
        ),
      }),
    ),
    ...maybe(
      'origin',
      group({
        ...maybe('azimuthal_gap_deg', num(originProps?.['azimuthal-gap'])),
        ...maybe('num_stations_used', num(originProps?.['num-stations-used'])),
        ...maybe(
          'horizontal_error_km',
          origin && originLocationQuality(origin, 'horizontal-error'),
        ),
        ...maybe('depth_error_km', origin && originLocationQuality(origin, 'vertical-error')),
        ...maybe('depth_type', originProps?.['depth-type']),
        ...maybe('review_status', originProps?.['review-status']),
        ...maybe('version_updated', productUpdateTimeIso(origin?.updateTime)),
      }),
    ),
    ...maybe(
      'finite_fault',
      group({
        ...(fault && projectFiniteFaultModel(fault)),
        ...maybe(
          'other_models',
          otherFaults.length > 0
            ? otherFaults.map((product) => ({
                ...maybe('code', product.code),
                ...projectFiniteFaultModel(product),
              }))
            : undefined,
        ),
      }),
    ),
    ...maybe('sequence', projectSequence(products['event-sequence']?.[0])),
    ...maybe('links', projectEventLinks(products)),
    ...maybe('notices', group(projectTexts(products['general-header']))),
    ...maybe('observed_impact', projectObservedImpact(products['impact-text'])),
  });
}

export class UsgsService {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  /** The last vocabulary parsed, shared by every caller of this service. */
  private vocabulary: { value: UsgsVocabulary; fetchedAtMs: number } | undefined;

  constructor(
    _config: AppConfig,
    _storage: StorageService,
    usgsBaseUrl: string,
    timeoutMs: number,
  ) {
    this.baseUrl = usgsBaseUrl.replace(/\/$/, '');
    this.timeoutMs = timeoutMs;
  }

  /** Fetch a pre-computed USGS real-time feed. */
  getFeed(
    magnitudeTier: 'all' | '1.0' | '2.5' | '4.5' | 'significant',
    timeWindow: 'hour' | 'day' | 'week' | 'month',
    ctx: Context,
  ): Promise<{ events: EarthquakeEvent[]; generatedAt: string; count: number; feedUrl: string }> {
    const feedUrl = `${this.baseUrl}/earthquakes/feed/v1.0/summary/${magnitudeTier}_${timeWindow}.geojson`;
    const reqCtx = makeReqCtx('UsgsService.getFeed', ctx);

    return withRetry(
      withTimeoutExpansion(this.timeoutMs, async ({ signal, timeoutMs }) => {
        const response = await fetchWithTimeout(feedUrl, timeoutMs, reqCtx, {
          signal,
          headers: { Accept: 'application/json' },
        });

        // fetchWithTimeout throws a status-mapped McpError on any non-2xx before
        // returning, so a Response here is always 2xx.
        const text = await readResponseText(response, 'USGS');
        if (HTML_BODY.test(text)) {
          throw serviceUnavailable(
            'USGS returned HTML instead of GeoJSON — likely rate-limited or a CDN error.',
            { feedUrl },
          );
        }

        const data = parseJsonBody(text, 'USGS', isFeed);
        const events = data.features.map(normalizeUsgsFeature);

        return {
          events,
          generatedAt: epochMsToIso(data.metadata.generated),
          count: data.metadata.count,
          feedUrl: data.metadata.url ?? feedUrl,
        };
      }),
      {
        operation: 'UsgsService.getFeed',
        deadlineMs: CALL_DEADLINE_MS,
        isTransient: isTransientUpstream,
        context: reqCtx,
        baseDelayMs: 1000,
        signal: ctx.signal,
      },
    );
  }

  /**
   * Query USGS FDSN event API. `params.offset` pages through the match set
   * (1-based, forwarded upstream). A nonempty page shorter than the limit
   * establishes the total from its own offset and size; an empty first page
   * establishes zero.
   * When the page fills the requested limit, a follow-up count query populates
   * totalCount with the real match total for the whole filter set. If that
   * follow-up fails, the page still returns and `countUnavailable` marks the
   * total as unknown rather than not attempted.
   */
  async searchEvents(
    params: EarthquakeQueryParams,
    ctx: Context,
  ): Promise<{
    events: EarthquakeEvent[];
    count: number;
    totalCount?: number;
    countUnavailable?: true;
  }> {
    const query = this.buildFdsnQuery(params);
    const url = `${this.baseUrl}/fdsnws/event/1/query?format=geojson&${query}`;
    const reqCtx = makeReqCtx('UsgsService.searchEvents', ctx);
    const deadline = Date.now() + CALL_DEADLINE_MS;

    const result = await withRetry(
      withTimeoutExpansion(this.timeoutMs, async ({ signal, timeoutMs }) => {
        const response = await fetchWithTimeout(url, timeoutMs, reqCtx, {
          signal,
          headers: { Accept: 'application/json' },
        });

        // fetchWithTimeout throws a status-mapped McpError on any non-2xx before
        // returning, so a Response here is always 2xx.
        const text = await readResponseText(response, 'USGS');
        if (HTML_BODY.test(text)) {
          throw serviceUnavailable('USGS returned HTML instead of GeoJSON.', { url });
        }

        const data = parseJsonBody(text, 'USGS', isFeatureCollection);
        const events = data.features.map(normalizeUsgsFeature);

        return {
          events,
          count: events.length,
        };
      }),
      {
        operation: 'UsgsService.searchEvents',
        deadlineMs: CALL_DEADLINE_MS,
        isTransient: isTransientUpstream,
        context: reqCtx,
        baseDelayMs: 1000,
        signal: ctx.signal,
      },
    );

    // A short page ends the match set, so its offset plus its size is the total. Empty
    // later pages cannot establish the total; full pages use the count endpoint without
    // making count failure fatal.
    const requestedLimit = params.limit ?? 100;
    if (result.count < requestedLimit && (result.count > 0 || (params.offset ?? 1) === 1))
      return { ...result, totalCount: (params.offset ?? 1) - 1 + result.count };
    if (result.count > 0 && result.count === requestedLimit) {
      // The total is a property of the filter set, not of the page — offset,
      // limit, and orderBy are stripped so every page reports the same total.
      const { limit: _limit, offset: _offset, orderBy: _orderBy, ...countParams } = params;
      try {
        const { count: totalCount } = await this.countEvents(
          countParams,
          ctx,
          Math.max(1, deadline - Date.now()),
        );
        return { ...result, totalCount };
      } catch (err) {
        if (isCancellation(err, ctx)) throw err;
        ctx.log.warning('Count sub-call for totalCount failed — returning results without it', {
          error: err instanceof Error ? err.message : String(err),
        });
        // A bare absent totalCount reads identically to "no count was needed",
        // so the failure is reported rather than inferred from the gap.
        return { ...result, countUnavailable: true };
      }
    }
    return result;
  }

  /**
   * Fetch a single event by USGS event ID. The single-event response carries a
   * `products` blob the list responses omit; it is projected into `detail` here
   * so the caller gets more than a search result already holds, without a second
   * request. `detail` is absent when the event carries no projectable product.
   *
   * `include` opts into product groups (see `loadEventIncludes`); every group but
   * `origins`, `moment_tensors`, and `summary` costs requests. One 50-second deadline
   * covers the event request and every product request, retries included. A product
   * failure degrades its groups and never fails the lookup; cancellation propagates.
   */
  async getEvent(
    eventId: string,
    ctx: Context,
    include: readonly EventIncludeGroup[] = [],
    pagerVersion: PagerVersion = 'latest',
    forecastVersion: ForecastVersion = 'latest',
  ): Promise<{ event: EarthquakeEvent; detail?: EarthquakeEventDetail } & EventIncludes> {
    eventId = eventId.trim();
    if (eventId.length === 0) {
      throw validationError('Provide a nonblank USGS event ID from a feed or search result.');
    }
    const parsedId = parseEventId(eventId);
    if (!parsedId.ok) {
      throw validationError(parsedId.message);
    }
    eventId = parsedId.eventId;
    const groups = normalizeIncludeGroups(include);
    const deadline = Date.now() + CALL_DEADLINE_MS;
    const url = `${this.baseUrl}/fdsnws/event/1/query?eventid=${encodeURIComponent(eventId)}&format=geojson`;
    const reqCtx = makeReqCtx('UsgsService.getEvent', ctx);

    const feature = await withRetry(
      async ({ signal, remainingMs }) => {
        const response = await fetchWithTimeout(
          url,
          Math.min(this.timeoutMs, remainingMs),
          reqCtx,
          {
            signal,
            headers: { Accept: 'application/json' },
          },
        );

        // fetchWithTimeout throws McpError(NotFound) for 404 before we reach here.
        // Non-404 non-2xx responses are also thrown by fetchWithTimeout.

        const text = await readResponseText(response, 'USGS');
        if (HTML_BODY.test(text)) {
          throw serviceUnavailable('USGS returned HTML instead of GeoJSON.', { eventId });
        }

        if (text.trim().length === 0) {
          throw notFound('USGS returned no event for the requested ID.', { eventId });
        }
        const raw = parseJsonBody(text, 'USGS', isEventDocument);
        const notTheEvent = () =>
          notFound(
            `No earthquake event found for ID "${eventId}". Verify the ID from a feed or search result.`,
            { eventId },
          );
        if (raw.type !== 'Feature') throw notTheEvent();
        // A Feature with no ID cannot be matched to the request, nor be the event it names, and
        // one the normalizer cannot read fails before the match below reads its properties.
        if (!isFeature(raw) || typeof raw.id !== 'string') throw malformedResponse('USGS');
        const requestedId = eventId.toLowerCase();
        if (
          raw.id.toLowerCase() !== requestedId &&
          !raw.properties.ids?.split(',').some((id) => id.trim().toLowerCase() === requestedId)
        ) {
          throw notTheEvent();
        }
        return raw;
      },
      {
        operation: 'UsgsService.getEvent',
        deadlineMs: CALL_DEADLINE_MS,
        isTransient: isTransientUpstream,
        context: reqCtx,
        baseDelayMs: 1000,
        signal: ctx.signal,
      },
    ).catch(async (err: unknown) => {
      if (!(err instanceof McpError) || err.data?.status !== 409) throw err;
      // The deletion is final even if the remaining lookup budget expires during enrichment.
      throw await deletedEventError(
        url,
        eventId,
        ctx,
        Math.min(this.timeoutMs, deadline - Date.now()),
      );
    });

    const products = feature.properties.products;
    const detail = projectDetail(products);
    let superseded: ReturnType<UsgsService['fetchSupersededProducts']> | undefined;
    const includes =
      groups.length > 0
        ? await loadEventIncludes(
            groups,
            products,
            (contentUrl) => this.fetchProductText(contentUrl, ctx, deadline),
            ctx,
            {
              pagerVersion,
              forecastVersion,
              deadline,
              fetchSupersededProducts: () =>
                (superseded ??= this.fetchSupersededProducts(feature.id, ctx, deadline)),
            },
          )
        : {};
    return {
      event: normalizeUsgsFeature(feature),
      ...(detail ? { detail } : {}),
      ...includes,
    };
  }

  /**
   * Fetch the `includesuperseded=true` event detail within what remains of the lookup's
   * deadline so each requested product history can inspect superseded entries.
   */
  private async fetchSupersededProducts(
    canonicalId: string,
    ctx: Context,
    deadline: number,
  ): Promise<Record<string, UsgsProduct[] | undefined> | undefined> {
    const budgetMs = deadline - Date.now();
    if (budgetMs <= 0) {
      throw new McpError(
        JsonRpcErrorCode.Timeout,
        'No time left for the superseded event request.',
      );
    }
    const url = `${this.baseUrl}/fdsnws/event/1/query?eventid=${encodeURIComponent(canonicalId)}&format=geojson&includesuperseded=true`;
    const reqCtx = makeReqCtx('UsgsService.getEventSuperseded', ctx);
    const feature = await withRetry(
      async ({ signal, remainingMs }) => {
        const response = await fetchWithTimeout(
          url,
          Math.min(this.timeoutMs, remainingMs),
          reqCtx,
          {
            signal,
            headers: { Accept: 'application/json' },
          },
        );
        const text = await readResponseText(response, 'USGS');
        if (HTML_BODY.test(text)) {
          throw serviceUnavailable('USGS returned HTML instead of GeoJSON.', {
            eventId: canonicalId,
          });
        }
        const raw = parseJsonBody(text, 'USGS', isEventDocument);
        if (raw.type !== 'Feature' || !isFeature(raw) || typeof raw.id !== 'string') {
          throw malformedResponse('USGS');
        }
        const expected = canonicalId.toLowerCase();
        if (
          raw.id.toLowerCase() !== expected &&
          !raw.properties.ids?.split(',').some((id) => id.trim().toLowerCase() === expected)
        ) {
          throw malformedResponse('USGS');
        }
        return raw;
      },
      {
        operation: 'UsgsService.getEventSuperseded',
        deadlineMs: budgetMs,
        isTransient: isTransientUpstream,
        context: reqCtx,
        baseDelayMs: 1000,
        signal: ctx.signal,
      },
    );
    return feature.properties.products;
  }

  /**
   * Download one product content file within what remains of the lookup's deadline.
   * Content URLs come from the upstream response, so only URLs on the configured
   * USGS origin are fetched, and redirects are not followed: USGS serves product
   * files directly, so a 3xx fails the request rather than reaching another host.
   */
  private async fetchProductText(
    contentUrl: string,
    ctx: Context,
    deadline: number,
  ): Promise<string> {
    if (new URL(contentUrl).origin !== new URL(this.baseUrl).origin) {
      throw new Error('Product content URL is not on the configured USGS origin; not fetched.');
    }
    const budgetMs = deadline - Date.now();
    if (budgetMs <= 0) {
      throw new McpError(JsonRpcErrorCode.Timeout, 'No time left for the product request.');
    }
    const reqCtx = makeReqCtx('UsgsService.getEventProduct', ctx);
    return await withRetry(
      async ({ signal, remainingMs }) => {
        const response = await fetchWithTimeout(
          contentUrl,
          Math.min(this.timeoutMs, remainingMs),
          reqCtx,
          // fetchWithTimeout throws a non-2xx, so under 'manual' a 3xx fails as
          // InvalidRequest, which withRetry does not retry.
          { signal, redirect: 'manual' },
        );
        const text = await response.text();
        if (HTML_BODY.test(text)) {
          throw serviceUnavailable('USGS returned HTML instead of the product file.');
        }
        return text;
      },
      {
        operation: 'UsgsService.getEventProduct',
        deadlineMs: budgetMs,
        context: reqCtx,
        baseDelayMs: 1000,
        signal: ctx.signal,
      },
    );
  }

  /**
   * The type lists USGS matches its event, magnitude, and product type filters against,
   * read to explain a zero result — so the read never sinks that result. One attempt, bounded
   * by REQUEST_TIMEOUT_MS and by what remains of the call's `deadline` (epoch ms), skipped
   * when nothing remains. Any failure logs and returns undefined; caller cancellation
   * propagates. A parsed copy serves every caller for 24 hours, and a failure is not cached.
   * Concurrent first calls each fetch on their own signal, so one caller's cancellation never
   * fails another's lookup.
   */
  async getVocabulary(ctx: Context, deadline: number): Promise<UsgsVocabulary | undefined> {
    const cached = this.vocabulary;
    if (cached && Date.now() - cached.fetchedAtMs < VOCABULARY_TTL_MS) return cached.value;
    const budgetMs = Math.min(this.timeoutMs, deadline - Date.now());
    if (budgetMs <= 0) return;
    const url = `${this.baseUrl}/fdsnws/event/1/application.json`;
    try {
      const response = await fetchWithTimeout(
        url,
        budgetMs,
        makeReqCtx('UsgsService.getVocabulary', ctx),
        { signal: ctx.signal, headers: { Accept: 'application/json' } },
      );
      const text = await readResponseText(response, 'USGS');
      const { eventtypes, magnitudetypes, producttypes } = parseJsonBody(
        text,
        'USGS',
        isVocabulary,
      );
      const value = { eventtypes, magnitudetypes, producttypes };
      this.vocabulary = { value, fetchedAtMs: Date.now() };
      return value;
    } catch (err) {
      if (isCancellation(err, ctx)) throw err;
      ctx.log.warning('USGS vocabulary lookup failed — returning the result without the check', {
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }
  }

  /**
   * Count events matching a query. One deadline covers every attempt and backoff: the
   * full call budget for a standalone count, or what remains of a search's.
   */
  countEvents(
    params: EarthquakeQueryParams,
    ctx: Context,
    deadlineMs = CALL_DEADLINE_MS,
  ): Promise<{
    count: number;
    maxAllowed: number | null;
    exceedsLimit: boolean;
  }> {
    const query = this.buildFdsnQuery(params);
    const url = `${this.baseUrl}/fdsnws/event/1/count?format=geojson&${query}`;
    const reqCtx = makeReqCtx('UsgsService.countEvents', ctx);

    return withRetry(
      withTimeoutExpansion(this.timeoutMs, async ({ signal, timeoutMs }) => {
        const response = await fetchWithTimeout(url, timeoutMs, reqCtx, {
          signal,
          headers: { Accept: 'application/json' },
        });

        // fetchWithTimeout throws a status-mapped McpError on any non-2xx before
        // returning, so a Response here is always 2xx.
        const text = await readResponseText(response, 'USGS');
        if (HTML_BODY.test(text)) {
          throw serviceUnavailable('USGS returned HTML instead of JSON.', { url });
        }

        const data = parseJsonBody(text, 'USGS', isCountResponse);
        const maxAllowed = data.maxAllowed ?? MAX_ORIGINS;
        return {
          count: data.count,
          maxAllowed,
          exceedsLimit: data.count > maxAllowed,
        };
      }),
      {
        operation: 'UsgsService.countEvents',
        deadlineMs,
        isTransient: isTransientUpstream,
        context: reqCtx,
        baseDelayMs: 1000,
        signal: ctx.signal,
      },
    );
  }

  /** Read the same filter set as countEvents under the remaining call deadline. */
  originTimes(params: EarthquakeQueryParams, ctx: Context, deadline: number) {
    const url = `${this.baseUrl}/fdsnws/event/1/query?${this.buildFdsnQuery(params)}`;
    return fetchOriginTimes('USGS', url, ctx, this.timeoutMs, deadline - Date.now());
  }

  /** Build FDSN query string from params. */
  private buildFdsnQuery(params: EarthquakeQueryParams): string {
    const q = new URLSearchParams();

    // != null, not truthy: an empty value must reach the querystring rather than be
    // silently dropped, so a tool's queryEcho can never report a filter that was not sent.
    if (params.startTime != null) q.set('starttime', params.startTime);
    if (params.endTime != null) q.set('endtime', params.endTime);
    if (params.updatedAfter != null) q.set('updatedafter', params.updatedAfter);
    if (params.minMagnitude != null) q.set('minmagnitude', String(params.minMagnitude));
    if (params.maxMagnitude != null) q.set('maxmagnitude', String(params.maxMagnitude));
    if (params.magnitudeType != null) q.set('magnitudetype', params.magnitudeType);
    if (params.productType != null) q.set('producttype', params.productType);
    if (params.reviewStatus != null) q.set('reviewstatus', params.reviewStatus);
    if (params.latitude != null) q.set('latitude', String(params.latitude));
    if (params.longitude != null) q.set('longitude', String(params.longitude));
    if (params.radiusKm != null) q.set('maxradiuskm', String(params.radiusKm));
    if (params.minLatitude != null) q.set('minlatitude', String(params.minLatitude));
    if (params.maxLatitude != null) q.set('maxlatitude', String(params.maxLatitude));
    if (params.minLongitude != null) q.set('minlongitude', String(params.minLongitude));
    if (params.maxLongitude != null) q.set('maxlongitude', String(params.maxLongitude));
    if (params.minDepthKm != null) q.set('mindepth', String(params.minDepthKm));
    if (params.maxDepthKm != null) q.set('maxdepth', String(params.maxDepthKm));
    // minalertlevel, not alertlevel: USGS defines alertlevel as an exact match, which
    // would drop yellow/orange/red events from the minimum the input documents.
    if (params.alertLevel) q.set('minalertlevel', params.alertLevel);
    if (params.minFelt != null) q.set('minfelt', String(params.minFelt));
    if (params.minSignificance != null) q.set('minsig', String(params.minSignificance));
    if (params.minMmi != null) q.set('minmmi', String(params.minMmi));
    if (params.minCdi != null) q.set('mincdi', String(params.minCdi));
    if (params.eventType != null) q.set('eventtype', params.eventType);
    if (params.limit != null) q.set('limit', String(params.limit));
    // FDSN offset is 1-based — offset=1 is the first match, and 0 is rejected.
    if (params.offset != null) q.set('offset', String(params.offset));
    if (params.orderBy) q.set('orderby', params.orderBy);

    return q.toString();
  }
}

// --- Init/accessor pattern ---

let _service: UsgsService | undefined;

export function initUsgsService(
  config: AppConfig,
  storage: StorageService,
  usgsBaseUrl: string,
  timeoutMs: number,
): void {
  _service = new UsgsService(config, storage, usgsBaseUrl, timeoutMs);
}

export function getUsgsService(): UsgsService {
  if (!_service) {
    throw new Error('UsgsService not initialized — call initUsgsService() in setup()');
  }
  return _service;
}

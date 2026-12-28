/**
 * @fileoverview Shared domain types for USGS and EMSC earthquake data.
 * @module services/usgs/types
 */

/**
 * Certainty with which a source asserts an event's classification — the first
 * character of EMSC's two-character event-type code. USGS publishes no such axis.
 */
export type EarthquakeEventCertainty = 'known' | 'suspected' | 'unknown' | 'unreported';

/**
 * Normalized earthquake event returned by both USGS and EMSC sources.
 *
 * Fields a source does not publish are never synthesized: `status` and
 * `tsunami` are null when the source reports no such value, and
 * `source_catalog` / `auth` are omitted entirely rather than filled in.
 */
export interface EarthquakeEvent {
  alert: 'green' | 'yellow' | 'orange' | 'red' | null;
  /** USGS only: the other network IDs `properties.ids` lists for the event, in upstream order. Absent when it lists none. */
  associated_ids?: string[];
  /** Agency or network the source names as authoritative — EMSC `auth`, USGS `net`. */
  auth?: string;
  azimuthal_gap_deg?: number;
  cdi: number | null;
  depth_km: number | null;
  detail_url?: string;
  /** EMSC-CSEM felt-report count, including an explicit zero. Absent for unlisted events. */
  emsc_felt_reports?: number;
  /** How certain the source is of `event_type`. EMSC only — USGS publishes no certainty axis. */
  event_certainty?: EarthquakeEventCertainty;
  /** Event classification in the QuakeML names USGS publishes; EMSC's `evtype` code is decoded to them. Absent when the source publishes none. */
  event_type?: string;
  event_url?: string;
  felt: number | null;
  id: string;
  latitude: number;
  longitude: number;
  magnitude: number | null;
  magnitude_type: string;
  minimum_distance_deg?: number;
  mmi: number | null;
  num_stations_used?: number;
  place: string;
  product_types?: string[];
  significance: number | null;
  /** Upstream catalog the solution came from, e.g. "EMSC-RTS". */
  source_catalog?: string;
  standard_error_s?: number;
  status: 'automatic' | 'reviewed' | 'deleted' | null;
  time: string;
  title: string;
  tsunami: number | null;
  updated: string;
}

/** Raw USGS GeoJSON feature properties from list/query responses. */
export interface UsgsFeatureProperties {
  alert?: string | null;
  cdi?: number | null;
  code?: string | null;
  detail?: string | null;
  dmin?: number | null;
  felt?: number | null;
  gap?: number | null;
  ids?: string | null;
  mag?: number | null;
  magType?: string | null;
  mmi?: number | null;
  net?: string | null;
  nst?: number | null;
  place?: string | null;
  /** Present on single-event (eventid) responses only; list responses omit it. */
  products?: Record<string, UsgsProduct[] | undefined>;
  rms?: number | null;
  sig?: number | null;
  sources?: string | null;
  status?: string | null;
  time?: number | null;
  title?: string | null;
  tsunami?: number | null;
  type?: string | null;
  types?: string | null;
  tz?: number | null;
  updated?: number | null;
  url?: string | null;
}

/**
 * One entry of `properties.products[<productType>]` on a single-event response.
 * Every value inside `properties` arrives as a string, including the numeric ones.
 */
export interface UsgsProduct<TProperties = Record<string, string | undefined>> {
  /** Product code. An origin's event ID can differ from this code. */
  code?: string;
  /**
   * Content files keyed by path. Text products carry their text inline under the `""` key:
   * `bytes`, with a `contentType` of `"text/plain"` or USGS's `"1"` for HTML.
   */
  contents?: Record<string, { bytes?: string; contentType?: string; url?: string } | undefined>;
  properties?: TProperties;
  /** Network that contributed the product. */
  source?: string;
  /** Product status, including "DELETE" for retractions and "CONFIRMED" or "MISSED" for ShakeAlert. */
  status?: string;
  /** Epoch-millisecond timestamp when USGS published this product version. */
  updateTime?: number;
}

/** `losspager` properties read by the detail projection. */
export interface UsgsLossPagerProperties {
  alertlevel?: string;
  'review-status'?: string;
}

/** `general-header`, `general-text`, and `impact-text` properties read by the text projections. */
export interface UsgsTextProductProperties {
  'review-status'?: string;
}

/** One USGS text product's text, from the content it carries inline. */
export interface EventText {
  /** Review state the product reports, e.g. "Reviewed". */
  review_status?: string;
  /** Plain text: published plain text as is, or HTML converted to text. */
  text: string;
  version_updated?: string;
}

/** `shakemap` properties read by the detail projection. */
export interface UsgsShakeMapProperties {
  maxmmi?: string;
  maxpga?: string;
  maxpgv?: string;
  'process-timestamp'?: string;
  'review-status'?: string;
  reviewstatus?: string;
  'shakemap-code-version'?: string;
  version?: string;
}

/** `dyfi` properties read by the detail projection. */
export interface UsgsDyfiProperties {
  maxmmi?: string;
  'num-responses'?: string;
}

/** Nodal angles shared by `moment-tensor` and `focal-mechanism` products. */
export interface UsgsNodalPlaneProperties {
  'nodal-plane-1-dip'?: string;
  'nodal-plane-1-rake'?: string;
  'nodal-plane-1-strike'?: string;
  'nodal-plane-2-dip'?: string;
  'nodal-plane-2-rake'?: string;
  'nodal-plane-2-strike'?: string;
}

/** `moment-tensor` properties read by the detail projection and the `moment_tensors` rows. */
export interface UsgsMomentTensorProperties extends UsgsNodalPlaneProperties {
  /** Who computed the solution, in published case (`us`, `gcmt`, `NC`); can differ from `source`. */
  'beachball-source'?: string;
  'derived-depth'?: string;
  'derived-magnitude'?: string;
  'derived-magnitude-type'?: string;
  /** Usually a 0–1 fraction. Values above 1 are percentages. */
  'percent-double-couple'?: string;
  'review-status'?: string;
  'scalar-moment'?: string;
}

/** `ground-failure` properties read by the detail projection. */
export interface UsgsGroundFailureProperties {
  'landslide-alert'?: string;
  'landslide-hazard-1std'?: string;
  'landslide-hazard-alert-color'?: string;
  'landslide-hazard-alert-value'?: string;
  'landslide-population-1std'?: string;
  'landslide-population-alert-color'?: string;
  'landslide-population-alert-value'?: string;
  'liquefaction-alert'?: string;
  'liquefaction-hazard-1std'?: string;
  'liquefaction-hazard-alert-color'?: string;
  'liquefaction-hazard-alert-value'?: string;
  'liquefaction-population-1std'?: string;
  'liquefaction-population-alert-color'?: string;
  'liquefaction-population-alert-value'?: string;
  'rupture-warning'?: string;
  'shakemap-version'?: string;
}

/** Per-hazard aggregate hazard and population exposure estimates from a `ground-failure` product. */
export interface GroundFailureHazardEstimate {
  /** Modeled area exposed to this hazard, in square kilometers. */
  aggregate_hazard?: number;
  /** One-standard-deviation range of modeled exposed area, in square kilometers. */
  hazard_1std?: [number, number];
  hazard_alert?: string;
  population?: number;
  population_1std?: [number, number];
  population_alert?: string;
}

/** `origin` properties read by the detail projection and the `origins` include group. */
export interface UsgsOriginProperties {
  'azimuthal-gap'?: string;
  depth?: string;
  /** How the depth was set, e.g. "from location" or "operator assigned". */
  'depth-type'?: string;
  'evaluation-status'?: string;
  eventsource?: string;
  eventsourcecode?: string;
  eventtime?: string;
  'horizontal-error'?: string;
  latitude?: string;
  longitude?: string;
  magnitude?: string;
  /** Uncertainty of `magnitude`, in magnitude units. */
  'magnitude-error'?: string;
  'magnitude-type'?: string;
  /** Distance to the nearest station, in degrees. */
  'minimum-distance'?: string;
  'num-phases-used'?: string;
  'num-stations-used'?: string;
  'review-status'?: string;
  /** RMS travel-time residual, in seconds. */
  'standard-error'?: string;
  /** Depth uncertainty in km — USGS names the vertical component this way. */
  'vertical-error'?: string;
}

/**
 * `finite-fault` properties read by the detail projection. `model-length` and `model-width`
 * size segment 1's model plane. Numbered fields identify individual segments.
 * Older products publish none of these.
 */
export interface UsgsFiniteFaultProperties {
  'derived-magnitude'?: string;
  'derived-magnitude-type'?: string;
  'maximum-slip'?: string;
  'model-length'?: string;
  'model-top'?: string;
  'model-width'?: string;
  'review-status'?: string;
  segments?: string;
  [key: `segment-${number}-${'dip' | 'strike'}`]: string | undefined;
  [key: `subfault-${number}-${'area' | 'length' | 'width'}`]: string | undefined;
}

/** One fault segment of a finite-fault model, as USGS publishes it. Never summed. */
export interface FiniteFaultSegment {
  dip?: number;
  length_km?: number;
  strike?: number;
  width_km?: number;
}

/** Earlier products can disagree with their model files on maximum slip. */
export const SLIP_CUTOFF_UTC = '2019-02-22T00:00:00Z';

/** One finite-fault model, with its own magnitude, grid, slip and model file. */
export interface FiniteFaultModel {
  magnitude?: number;
  magnitude_type?: string;
  max_slip_m?: number;
  model_url?: string;
  plane_length_km?: number;
  plane_width_km?: number;
  review_status?: string;
  segments?: FiniteFaultSegment[];
  top_depth_km?: number;
  version_updated?: string;
}

/** A distinct impact report in USGS order, independent of PAGER estimates. */
export type ImpactStatement = Pick<EventText, 'text' | 'version_updated'>;

/** The catalog window and region published with an event, independent of forecast revisions. */
export interface EventSequence {
  end?: string;
  region?: NonNullable<AftershockForecast['region']>;
  review_status?: string;
  start?: string;
  type?: string;
  version_updated?: string;
}

/** One impact or general link, with the contributing product's provenance. */
export interface EventLink {
  source?: string;
  text: string;
  url: string;
  version_updated?: string;
}

/** Strike, dip, and rake of one nodal plane of a moment-tensor solution, in degrees. */
export interface NodalPlane {
  dip: number;
  rake: number;
  strike: number;
}

/**
 * Curated projection of the `products` blob USGS attaches to a single-event
 * response. Each group is present only when the event carries that product and
 * at least one of its fields parsed — a bare automatic event usually has none.
 */
export interface EarthquakeEventDetail {
  dyfi?: {
    map_url?: string;
    max_cdi?: number;
    responses?: number;
    version_updated?: string;
  };
  /** The first `finite-fault` product, with every further one in USGS order. */
  finite_fault?: FiniteFaultModel & {
    other_models?: (FiniteFaultModel & { code?: string })[];
  };
  ground_failure?: {
    landslide?: GroundFailureHazardEstimate;
    landslide_alert?: string;
    liquefaction?: GroundFailureHazardEstimate;
    liquefaction_alert?: string;
    rupture_warning?: boolean;
    shakemap_version?: number;
    version_updated?: string;
  };
  links?: EventLink[];
  losspager?: {
    alert_level?: string;
    report_url?: string;
    review_status?: string;
    version_updated?: string;
  };
  moment_tensor?: {
    derived_depth_km?: number;
    magnitude?: number;
    magnitude_type?: string;
    nodal_plane_1?: NodalPlane;
    nodal_plane_2?: NodalPlane;
    nodal_planes_from?: {
      code?: string;
      product: 'moment-tensor' | 'focal-mechanism';
      source?: string;
      version_updated?: string;
    };
    percent_double_couple?: number;
    scalar_moment_nm?: number;
    source?: string;
    version_updated?: string;
  };
  /** Every `general-header` product's text, in upstream order. */
  notices?: EventText[];
  /** First usable inline impact statement, with subsequent distinct reports in USGS order. */
  observed_impact?: ImpactStatement & { other_statements?: ImpactStatement[] };
  origin?: {
    azimuthal_gap_deg?: number;
    depth_error_km?: number;
    depth_type?: string;
    horizontal_error_km?: number;
    num_stations_used?: number;
    review_status?: string;
    version_updated?: string;
  };
  sequence?: EventSequence;
  shakemap?: {
    code_version?: string;
    intensity_map_url?: string;
    max_mmi?: number;
    max_pga?: number;
    max_pgv?: number;
    process_time?: string;
    review_status?: string;
    version?: number;
    version_updated?: string;
  };
}

/** Opt-in `earthquake_get_event` groups, in the order responses report them. */
export const EVENT_INCLUDE_GROUPS = [
  'origins',
  'magnitudes',
  'moment_tensors',
  'arrivals',
  'aftershock_forecast',
  'pager',
  'dyfi_places',
  'summary',
  'city_shaking',
  'shake_alert',
] as const;

export type EventIncludeGroup = (typeof EVENT_INCLUDE_GROUPS)[number];

/** One contributed origin solution, from an `origin` product on the single-event response. */
export interface EventOrigin {
  azimuthal_gap_deg?: number;
  depth_error_km?: number;
  depth_km?: number;
  depth_type?: string;
  evaluation_status?: string;
  event_id?: string;
  horizontal_error_km?: number;
  /** True for the first origin product — the one USGS ranks as preferred. */
  is_preferred: boolean;
  latitude?: number;
  longitude?: number;
  magnitude?: number;
  /** Uncertainty of `magnitude` as the origin product publishes it, in magnitude units. */
  magnitude_error?: number;
  magnitude_type?: string;
  minimum_distance_deg?: number;
  num_phases_used?: number;
  num_stations_used?: number;
  review_status?: string;
  source?: string;
  standard_error_s?: number;
  time?: string;
}

/** One event-level magnitude solution from the preferred phase-data QuakeML. */
export interface EventMagnitude {
  agency?: string;
  /** Confidence level of `uncertainty`, in percent (QuakeML `mag/confidenceLevel`). */
  confidence_level?: number;
  evaluation_mode?: string;
  evaluation_status?: string;
  is_preferred: boolean;
  station_count?: number;
  type?: string;
  /** Uncertainty of `value`, in magnitude units (QuakeML `mag/uncertainty`). */
  uncertainty?: number;
  value?: number;
}

/** One contributed solution, from a `moment-tensor` product on the single-event response. */
export interface EventMomentTensor {
  code?: string;
  /** Centroid depth of this solution, in km. */
  derived_depth_km?: number;
  /** The preferred USGS product or a solution EMSC explicitly marks preferred. */
  is_preferred: boolean;
  magnitude?: number;
  magnitude_type?: string;
  nodal_plane_1?: NodalPlane;
  nodal_plane_2?: NodalPlane;
  /** EMSC fraction or original USGS value. Values above 1 are percentages. */
  percent_double_couple?: number;
  review_status?: string;
  /** Scalar seismic moment, in newton-metres. */
  scalar_moment_nm?: number;
  /** Who computed the solution (`beachball-source`), as published. */
  solution_source?: string;
  /** Network that filed the product. */
  source?: string;
  version_updated?: string;
}

/** One phase arrival on the preferred origin, joined to its pick. */
export interface EventArrival {
  azimuth_deg?: number;
  channel?: string;
  distance_deg?: number;
  location?: string;
  network?: string;
  phase?: string;
  station?: string;
  time?: string;
  time_residual_s?: number;
  time_weight?: number;
}

/** Probability and expected count of aftershocks at or above one magnitude. */
interface AftershockForecastBin {
  count_median?: number;
  count_p95_max?: number;
  count_p95_min?: number;
  magnitude: number;
  probability: number;
}

/** One forecast window of the USGS Operational Aftershock Forecast. */
interface AftershockForecastWindow {
  above_mainshock?: { magnitude: number; probability: number };
  bins: AftershockForecastBin[];
  end: string;
  label: string;
  start: string;
}

/** Projection of the `oaf` product's `forecast.json`. */
export interface AftershockForecast {
  advisory_window: string;
  created: string;
  expires: string;
  model?: string;
  next_update?: string;
  observed?: { magnitude: number; count: number }[];
  region?: { latitude: number; longitude: number; radius_km: number };
  windows: AftershockForecastWindow[];
}

/** Selection of the preferred forecast, earliest revision, or full history. */
export type ForecastVersion = 'latest' | 'first' | 'all';

/** One catalog revision, keeping the catalog timestamp even when the file is unavailable. */
export type AftershockForecastRevision = { version_updated?: string } & (
  | AftershockForecast
  | { reason: 'fetch_failed' }
);

/** One probability bracket of a PAGER loss estimate, from `min` (inclusive) to `max` (exclusive). */
interface PagerLossBin {
  color?: string;
  max: number;
  min: number;
  probability: number;
}

/** One PAGER loss estimate: fatalities in deaths, economic loss in millions of USD. */
interface PagerLossEstimate {
  bins: PagerLossBin[];
  level?: string;
}

/**
 * Projection of a `losspager` product's `json/alerts.json`, `json/exposures.json`,
 * and `json/comments.json`, plus product-level version metadata. Exposure arrays
 * align with `mmi`.
 */
export interface PagerEstimates {
  alert_level?: string;
  context?: {
    building_vulnerability?: string;
    past_earthquake?: string;
    secondary_hazards?: string;
  };
  economic: PagerLossEstimate;
  exposure: {
    countries: { country_code: string; country_name?: string; population: number[] }[];
    mmi: number[];
    population: number[];
  };
  fatality: PagerLossEstimate;
  impact?: string[];
  version_updated?: string;
}

/** Which PAGER version(s) to read when `pager` is included. */
export type PagerVersion = 'latest' | 'first' | 'all';

/** One published PAGER version in the chronological `pager_versions` timeline. */
export interface PagerVersionSummary {
  alert_level?: string;
  version_updated?: string;
}

/** One place intensity row from a USGS DYFI `cdi_zip.txt` file. */
export interface DyfiPlace {
  cdi: number;
  distance_km: number;
  latitude: number;
  longitude: number;
  place: string;
  responses: number;
  std_dev?: number;
  suspect?: true;
}

/** Projection of the preferred `dyfi` product's `cdi_zip.txt` file, sorted by CDI descending. */
export interface DyfiPlaces {
  place_count: number;
  places: DyfiPlace[];
  response_count: number;
}

/** Every modeled city intensity from the preferred PAGER product, highest MMI first. */
export interface CityShaking {
  cities: {
    country_code?: string;
    is_capital: boolean;
    latitude: number;
    longitude: number;
    mmi: number;
    name: string;
    population?: number;
  }[];
  city_count: number;
  version_updated?: string;
}

/** USGS post-event ShakeAlert summary. A missed alert can carry only product metadata. */
export interface ShakeAlert {
  announcement?: string;
  cities?: { distance_km: number; mmi: number; name: string; warning_time_s: number }[];
  initial_alert?: { magnitude: number; num_stations?: number; seconds_after_origin: number };
  phone_alerts?: string;
  review_status?: string;
  status?: string;
  version_updated?: string;
}

/** A requested include group the response does not carry, and why. */
export interface UnavailableInclude {
  group: EventIncludeGroup;
  reason: 'not_published' | 'fetch_failed' | 'not_read_from_source';
}

/** The include groups an event lookup returns — each present only when requested and available. */
export interface EventIncludes {
  aftershock_forecast?: AftershockForecast;
  aftershock_forecasts?: AftershockForecastRevision[];
  arrivals?: EventArrival[];
  city_shaking?: CityShaking;
  dyfi_places?: DyfiPlaces;
  magnitudes?: EventMagnitude[];
  /** All contributed solutions, preferred first. */
  moment_tensors?: EventMomentTensor[];
  origins?: EventOrigin[];
  pager?: PagerEstimates;
  pager_versions?: PagerVersionSummary[];
  shake_alert?: ShakeAlert;
  /** Every `general-text` product's text, in upstream order. */
  summary?: EventText[];
  unavailable_includes?: UnavailableInclude[];
}

/** Raw USGS GeoJSON feature. */
export interface UsgsFeature {
  geometry: {
    type: 'Point';
    coordinates: [number, number, number | null]; // [lon, lat, depth_km] — depth is null for historical events
  };
  id: string;
  properties: UsgsFeatureProperties;
  type: 'Feature';
}

/** Raw USGS GeoJSON FeatureCollection response. */
export interface UsgsFeatureCollection {
  bbox?: number[];
  features: UsgsFeature[];
  metadata: {
    generated: number;
    url: string;
    title: string;
    status: number;
    api: string;
    count: number;
  };
  type: 'FeatureCollection';
}

/** Raw USGS count response. */
export interface UsgsCountResponse {
  count: number;
  maxAllowed: number;
}

/**
 * The type lists USGS publishes at `/fdsnws/event/1/application.json`, as published: the
 * values its `eventtype`, `magnitudetype`, and `producttype` filters match. USGS matches them
 * case-insensitively and returns zero events for a value outside them.
 */
export interface UsgsVocabulary {
  eventtypes: string[];
  magnitudetypes: string[];
  producttypes: string[];
}

/** Raw EMSC event properties. */
export interface EmscEventProperties {
  auth?: string | null;
  depth?: number | null;
  evtype?: string | null;
  flynn_region?: string | null;
  lastupdate?: string;
  lat?: number | null;
  lon?: number | null;
  mag?: number | null;
  magtype?: string | null;
  source_catalog?: string | null;
  time?: string;
  unid?: string;
}

/** Raw EMSC GeoJSON feature. */
export interface EmscFeature {
  geometry: {
    type: 'Point';
    coordinates: [number, number, number | null];
  };
  id?: string;
  properties: EmscEventProperties;
  type: 'Feature';
}

/** Raw EMSC JSON response (format=json). */
export interface EmscFeatureCollection {
  features: EmscFeature[];
  type: 'FeatureCollection';
}

/** Raw EMSC count response. */
export interface EmscCountResponse {
  count: number;
}

/** USGS catalog ceiling for radius searches and reusable forecast circles. */
export const MAX_RADIUS_KM = 20001.6;

/** Query parameters shared by both USGS and EMSC search/count endpoints. */
export interface EarthquakeQueryParams {
  alertLevel?: string;
  endTime?: string;
  /** FDSN `eventtype` filter. USGS-only — EMSC's endpoint rejects the parameter outright. */
  eventType?: string;
  latitude?: number;
  limit?: number;
  longitude?: number;
  magnitudeType?: string;
  maxDepthKm?: number;
  /** FDSN `maxlatitude` — northern edge of a bounding box, in degrees. */
  maxLatitude?: number;
  /** FDSN `maxlongitude` — eastern edge of a bounding box, in degrees. Extends past ±180 for an antimeridian box. */
  maxLongitude?: number;
  maxMagnitude?: number;
  /** FDSN `mincdi` — minimum DYFI community intensity, 1–12. USGS-only — EMSC rejects the parameter. */
  minCdi?: number;
  minDepthKm?: number;
  minFelt?: number;
  /** FDSN `minlatitude` — southern edge of a bounding box, in degrees. */
  minLatitude?: number;
  /** FDSN `minlongitude` — western edge of a bounding box, in degrees. Extends past ±180 for an antimeridian box. */
  minLongitude?: number;
  minMagnitude?: number;
  /** FDSN `minmmi` — minimum ShakeMap intensity on land (Modified Mercalli), 1–12. USGS-only — EMSC rejects the parameter. */
  minMmi?: number;
  minSignificance?: number;
  /** 1-based index of the first event to return. Both FDSN upstreams reject 0. */
  offset?: number;
  orderBy?: string;
  productType?: string;
  radiusKm?: number;
  reviewStatus?: 'automatic' | 'reviewed';
  startTime?: string;
  /** FDSN catalog revision cutoff independent of the event origin window. */
  updatedAfter?: string;
}

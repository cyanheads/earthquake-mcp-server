/**
 * @fileoverview Shared Zod schemas for earthquake event output fields used across tool definitions.
 * @module mcp-server/tools/schemas
 */

import { z } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline, markdownLink } from '@cyanheads/mcp-ts-core/utils';
import { EVENT_INCLUDE_GROUPS } from '@/services/usgs/types.js';

/** Zod schema for a normalized earthquake event returned by feeds and search results. */
export const EarthquakeEventSchema = z.object({
  id: z.string().describe('USGS or EMSC event identifier.'),
  title: z.string().describe('Event summary, e.g. "M 6.0 - Hawaii".'),
  magnitude: z
    .number()
    .nullable()
    .describe('Preferred magnitude; null if not computed (title: "M ?").'),
  magnitude_type: z.string().describe('Magnitude type (ml, mww, mw, mb, etc.).'),
  time: z.string().describe('ISO 8601 UTC origin time.'),
  updated: z.string().describe('ISO 8601 UTC time this record was last updated.'),
  place: z.string().describe('Nearest named location.'),
  latitude: z.number().describe('Epicenter latitude in decimal degrees.'),
  longitude: z.number().describe('Epicenter longitude in decimal degrees.'),
  depth_km: z.number().nullable().describe('Hypocenter depth in km; null if unmeasured.'),
  felt: z
    .number()
    .nullable()
    .describe(
      'DYFI (Did You Feel It?) response count; null if no USGS reports or source has no DYFI (EMSC). Null does not mean unfelt.',
    ),
  cdi: z
    .number()
    .nullable()
    .describe(
      'Maximum DYFI Community Decimal Intensity (0–12); null if uncomputed or unsupported (EMSC).',
    ),
  mmi: z
    .number()
    .nullable()
    .describe(
      'Maximum ShakeMap Modified Mercalli intensity (1–12); null without a ShakeMap, when the ShakeMap computed no intensity, or for EMSC.',
    ),
  alert: z
    .enum(['green', 'yellow', 'orange', 'red'])
    .nullable()
    .describe('PAGER estimated impact; null without an assessment or for EMSC.'),
  tsunami: z
    .number()
    .nullable()
    .describe(
      'USGS tsunami flag: 1 for large oceanic events, 0 otherwise; null if unpublished (EMSC). Not a warning or evidence of a tsunami; check NOAA tsunami.gov for alerts.',
    ),
  significance: z
    .number()
    .nullable()
    .describe(
      'USGS significance (0–2000+), combining magnitude, felt reports and PAGER; null if uncomputed or for EMSC.',
    ),
  status: z
    .enum(['automatic', 'reviewed', 'deleted'])
    .nullable()
    .describe(
      'Review state: automatic (unverified), reviewed (analyst checked), or deleted. Null if unpublished (EMSC, or a USGS record without one of these values); such solutions remain unverified and subject to revision.',
    ),
  source_catalog: z
    .string()
    .optional()
    .describe('Solution catalog, e.g. EMSC-RTS (real-time, subject to revision). Absent for USGS.'),
  auth: z
    .string()
    .optional()
    .describe('Authoritative agency/network code (EMSC auth or USGS net); absent if unpublished.'),
  event_type: z
    .string()
    .optional()
    .describe(
      'QuakeML classification (earthquake, quarry blast, explosion, etc.). EMSC codes decode to USGS names; unknown codes pass through verbatim. Certainty is separate. Absent if unpublished; either catalog includes non-tectonic events.',
    ),
  event_certainty: z
    .enum(['known', 'suspected', 'unknown', 'unreported'])
    .optional()
    .describe(
      'EMSC classification certainty: known (asserted), suspected, unknown, or unreported. Suspected is not confirmed. Absent for USGS and unrecognized EMSC codes.',
    ),
  event_url: z.string().optional().describe('USGS event page URL. Present for USGS events only.'),
  detail_url: z
    .string()
    .optional()
    .describe('URL to fetch the full GeoJSON detail record. Present in USGS list responses.'),
  associated_ids: z
    .array(z.string())
    .optional()
    .describe(
      'Other network IDs USGS lists for this event, in upstream order; earthquake_get_event accepts them. Absent when USGS lists none, and for EMSC events.',
    ),
});

/** Inferred from EarthquakeEventSchema — the output type for a normalized earthquake event. */
export type EarthquakeEventOutput = z.infer<typeof EarthquakeEventSchema>;

/** One nodal plane of a moment-tensor solution. */
const NodalPlaneSchema = z.object({
  strike: z.number().describe('Fault plane strike in degrees clockwise from north (0–360).'),
  dip: z.number().describe('Fault plane dip in degrees from horizontal (0–90).'),
  rake: z
    .number()
    .describe('Slip direction, degrees (-180..180): ~90 reverse, ~-90 normal, ~0/180 strike-slip.'),
});

/** Per-hazard aggregate hazard and population exposure estimates from a `ground-failure` product. */
const GroundFailureHazardSchema = z.object({
  aggregate_hazard: z
    .number()
    .optional()
    .describe(
      'Modeled aggregate hazard metric for this hazard (area-weighted probability index; 0 when no hazard area is modeled).',
    ),
  hazard_alert: z
    .string()
    .optional()
    .describe(
      'Alert color for the aggregate hazard estimate — "green", "yellow", "orange", or "red".',
    ),
  hazard_1std: z
    .tuple([z.number(), z.number()])
    .optional()
    .describe(
      'One-standard-deviation [low, high] range for aggregate_hazard; absent when USGS reports "None" or omits it.',
    ),
  population: z
    .number()
    .optional()
    .describe('Estimated population exposed to this hazard; 0 when no exposure is modeled.'),
  population_alert: z
    .string()
    .optional()
    .describe(
      'Alert color for the population exposure estimate — "green", "yellow", "orange", or "red".',
    ),
  population_1std: z
    .tuple([z.number(), z.number()])
    .optional()
    .describe(
      'One-standard-deviation [low, high] range for population; absent when USGS reports "None" or omits it.',
    ),
});

type GroundFailureHazardOutput = z.infer<typeof GroundFailureHazardSchema>;

/**
 * Curated projection of the analysis products USGS attaches to a single-event
 * response. Every group is optional and omitted when no projected field is
 * available. Absence never implies zero impact or proves no product was produced.
 */
export const EarthquakeDetailSchema = z.object({
  losspager: z
    .object({
      alert_level: z
        .string()
        .optional()
        .describe('PAGER impact alert level — "green", "yellow", "orange", or "red".'),
      version_updated: z
        .string()
        .optional()
        .describe('ISO 8601 UTC timestamp when USGS published this PAGER version.'),
      report_url: z
        .string()
        .optional()
        .describe('URL of the PAGER one-page PDF summary of estimated impact.'),
    })
    .optional()
    .describe(
      'PAGER alert, version timestamp, and report link. The fatality and economic-loss brackets behind the alert, and population exposure, come from the pager include group of earthquake_get_event. Absent without projected fields.',
    ),
  shakemap: z
    .object({
      code_version: z
        .string()
        .optional()
        .describe('ShakeMap producer code version reported by USGS.'),
      max_mmi: z
        .number()
        .optional()
        .describe(
          'Maximum modeled shaking intensity across the ShakeMap grid (Modified Mercalli).',
        ),
      max_pga: z
        .number()
        .optional()
        .describe('Maximum modeled peak ground acceleration, in g (fraction of standard gravity).'),
      max_pgv: z.number().optional().describe('Maximum modeled peak ground velocity, in cm/s.'),
      intensity_map_url: z
        .string()
        .optional()
        .describe('URL of the rendered ShakeMap intensity map image.'),
    })
    .optional()
    .describe('ShakeMap modeled ground-motion summary. Absent without projected fields.'),
  dyfi: z
    .object({
      responses: z.number().optional().describe('Public DYFI (Did You Feel It?) report count.'),
      max_cdi: z
        .number()
        .optional()
        .describe('Maximum Community Decimal Intensity derived from those reports (0–12 scale).'),
      map_url: z.string().optional().describe('URL of the rendered DYFI intensity map image.'),
    })
    .optional()
    .describe('Felt-report summary. Absent without projected fields.'),
  moment_tensor: z
    .object({
      scalar_moment_nm: z.number().optional().describe('Scalar seismic moment, newton-metres.'),
      derived_depth_km: z.number().optional().describe('Moment-tensor centroid depth, km.'),
      magnitude: z.number().optional().describe('Magnitude from the preferred moment tensor.'),
      magnitude_type: z.string().optional().describe('Preferred moment-tensor magnitude type.'),
      percent_double_couple: z
        .number()
        .optional()
        .describe('Double-couple fraction of the preferred tensor, as published (0–1).'),
      source: z
        .string()
        .optional()
        .describe('Network that contributed the preferred moment tensor.'),
      nodal_plane_1: NodalPlaneSchema.optional().describe(
        'First nodal plane; either plane may be the fault.',
      ),
      nodal_plane_2: NodalPlaneSchema.optional().describe(
        'Auxiliary nodal plane; seismic data alone cannot distinguish the true fault.',
      ),
      nodal_planes_from: z
        .object({
          product: z.enum(['moment-tensor', 'focal-mechanism']).describe('USGS product type.'),
          source: z.string().optional().describe('Network that contributed the nodal planes.'),
          code: z.string().optional().describe('Code of the product supplying the nodal planes.'),
        })
        .optional()
        .describe('Product supplying the returned nodal plane or planes.'),
    })
    .optional()
    .describe('Focal mechanism; absent without projected fields.'),
  ground_failure: z
    .object({
      landslide_alert: z
        .string()
        .optional()
        .describe(
          'Overall landslide alert level — "green", "yellow", "orange", or "red" (higher of hazard and population alerts).',
        ),
      landslide: GroundFailureHazardSchema.optional().describe(
        'Landslide aggregate hazard and population exposure estimates behind landslide_alert; absent when no estimate fields are published.',
      ),
      liquefaction_alert: z
        .string()
        .optional()
        .describe(
          'Overall liquefaction alert level — "green", "yellow", "orange", or "red" (higher of hazard and population alerts).',
        ),
      liquefaction: GroundFailureHazardSchema.optional().describe(
        'Liquefaction aggregate hazard and population exposure estimates behind liquefaction_alert; absent when no estimate fields are published.',
      ),
    })
    .optional()
    .describe(
      'Secondary-hazard (landslide and liquefaction) alert levels and underlying hazard and population estimates. Absent without projected fields.',
    ),
  origin: z
    .object({
      azimuthal_gap_deg: z
        .number()
        .optional()
        .describe(
          'Largest station azimuthal gap, degrees; >~180 means poorly constrained location.',
        ),
      num_stations_used: z
        .number()
        .optional()
        .describe('Number of seismic stations used in the location solution.'),
      horizontal_error_km: z
        .number()
        .optional()
        .describe('Horizontal location uncertainty in kilometers.'),
      depth_error_km: z.number().optional().describe('Depth uncertainty in kilometers.'),
      depth_type: z
        .string()
        .optional()
        .describe(
          'How the depth was set, as published, e.g. "from location" or "operator assigned" (fixed, not solved for).',
        ),
      review_status: z
        .string()
        .optional()
        .describe('Origin review state published by its network.'),
    })
    .optional()
    .describe(
      'Location-quality metrics for the preferred origin; absent without projected fields.',
    ),
  finite_fault: z
    .object({
      rupture_length_km: z
        .number()
        .optional()
        .describe('Modeled rupture length along strike, in kilometers.'),
      rupture_width_km: z
        .number()
        .optional()
        .describe('Modeled rupture width down dip, in kilometers.'),
      model_url: z.string().optional().describe('URL of the finite-fault rupture model file.'),
    })
    .optional()
    .describe('Finite-fault rupture model for large events; absent without projected fields.'),
});

/** Inferred from EarthquakeDetailSchema — the product projection for a single event. */
export type EarthquakeDetailOutput = z.infer<typeof EarthquakeDetailSchema>;

/** Render a projected field with its unit, or say the product omitted it. Never implies zero. */
function detailValue(value: number | string | undefined, unit = ''): string {
  return value == null ? 'not published' : `${literalText(value)}${unit}`;
}

/** CommonMark normalizes CR and NUL. Keep those values recoverable as quoted JSON. */
function literalText(value: string | number): string {
  if (typeof value === 'number') return String(value);
  return escapeMarkdownInline(/[\r\0]/.test(value) ? JSON.stringify(value) : value);
}

/** Headings and tables cannot contain a physical line break in one value. */
function needsJson(value: string | number | undefined): boolean {
  return typeof value === 'string' && /[\r\n\0]/.test(value);
}

/** Pretty JSON retains its complete value, including line breaks. */
function jsonBlock(value: object): string[] {
  return ['', '```json', JSON.stringify(value, null, 2), '```', ''];
}

function link(url: string): string {
  return /[\r\n\0]/.test(url) ? literalText(JSON.stringify(url)) : markdownLink(url, url);
}

/** Render one ground-failure hazard's overall alert and underlying hazard/population estimates. */
function formatGroundFailureHazard(
  label: string,
  alert: string | undefined,
  estimate: GroundFailureHazardOutput | undefined,
): string {
  const head = `${label} alert: ${detailValue(alert)}`;
  if (!estimate) return head;
  const hazardParts: string[] = [];
  if (estimate.aggregate_hazard !== undefined) {
    hazardParts.push(`aggregate hazard: ${estimate.aggregate_hazard}`);
  }
  if (estimate.hazard_alert !== undefined) {
    hazardParts.push(`hazard alert: ${literalText(estimate.hazard_alert)}`);
  }
  if (estimate.hazard_1std !== undefined) {
    hazardParts.push(`hazard 1-std: ${estimate.hazard_1std[0]} to ${estimate.hazard_1std[1]}`);
  }
  const popParts: string[] = [];
  if (estimate.population !== undefined) {
    popParts.push(`population: ${estimate.population}`);
  }
  if (estimate.population_alert !== undefined) {
    popParts.push(`population alert: ${literalText(estimate.population_alert)}`);
  }
  if (estimate.population_1std !== undefined) {
    popParts.push(
      `population 1-std: ${estimate.population_1std[0]} to ${estimate.population_1std[1]}`,
    );
  }
  const sections = [hazardParts.join(', '), popParts.join(', ')].filter((part) => part.length > 0);
  return sections.length > 0 ? `${head} (${sections.join('; ')})` : head;
}

/**
 * Render the product projection as markdown lines. Renders every schema field for
 * format-parity, and says so plainly when a group is absent rather than implying zero.
 */
export function formatEventDetail(detail: EarthquakeDetailOutput | undefined): string[] {
  const lines: string[] = ['', '### Analysis products'];
  if (detail == null || Object.keys(detail).length === 0) {
    lines.push(
      '_No projected analysis fields are available for this event; this does not imply zero impact._',
    );
    return lines;
  }

  const pager = detail.losspager;
  if (pager) {
    lines.push(
      `**PAGER:** Alert level: ${detailValue(pager.alert_level)}` +
        (pager.version_updated ? ` | Updated: ${literalText(pager.version_updated)}` : '') +
        (pager.report_url ? ` | Report: ${link(pager.report_url)}` : ''),
    );
  }

  const shakemap = detail.shakemap;
  if (shakemap) {
    lines.push(
      `**ShakeMap:** Max MMI: ${detailValue(shakemap.max_mmi)} | ` +
        `Max PGA: ${detailValue(shakemap.max_pga, ' g')} | ` +
        `Max PGV: ${detailValue(shakemap.max_pgv, ' cm/s')}` +
        (shakemap.code_version ? ` | Code version: ${literalText(shakemap.code_version)}` : '') +
        (shakemap.intensity_map_url ? ` | Intensity map: ${link(shakemap.intensity_map_url)}` : ''),
    );
  }

  const dyfi = detail.dyfi;
  if (dyfi) {
    lines.push(
      `**DYFI:** Responses: ${detailValue(dyfi.responses)} | ` +
        `Max CDI: ${detailValue(dyfi.max_cdi)}` +
        (dyfi.map_url ? ` | Map: ${link(dyfi.map_url)}` : ''),
    );
  }

  const tensor = detail.moment_tensor;
  if (tensor) {
    const planes = [tensor.nodal_plane_1, tensor.nodal_plane_2]
      .map((plane, index) =>
        plane
          ? `Nodal plane ${index + 1}: strike ${plane.strike}°, dip ${plane.dip}°, rake ${plane.rake}°`
          : undefined,
      )
      .filter((text) => text != null);
    const provenance = tensor.nodal_planes_from;
    if (provenance) {
      const attribution: string[] = [provenance.product];
      if (provenance.source !== undefined)
        attribution.push(`source: ${literalText(provenance.source)}`);
      if (provenance.code !== undefined) attribution.push(`code: ${literalText(provenance.code)}`);
      planes.push(`Nodal planes from: ${attribution.join(' / ')}`);
    }
    const hasTensorMetadata =
      tensor.scalar_moment_nm !== undefined ||
      tensor.derived_depth_km !== undefined ||
      tensor.magnitude !== undefined ||
      tensor.magnitude_type !== undefined ||
      tensor.percent_double_couple !== undefined ||
      tensor.source !== undefined;
    if (hasTensorMetadata || provenance?.product !== 'focal-mechanism') {
      const metadata = [
        `Scalar moment: ${detailValue(tensor.scalar_moment_nm, ' N·m')}`,
        `Derived depth: ${detailValue(tensor.derived_depth_km, ' km')}`,
      ];
      if (tensor.magnitude !== undefined) metadata.push(`Magnitude: ${tensor.magnitude}`);
      if (tensor.magnitude_type !== undefined)
        metadata.push(`Magnitude type: ${literalText(tensor.magnitude_type)}`);
      if (tensor.percent_double_couple !== undefined) {
        metadata.push(`Double-couple fraction: ${tensor.percent_double_couple}`);
      }
      if (tensor.source !== undefined)
        metadata.push(`Tensor source: ${literalText(tensor.source)}`);
      lines.push(`**Moment tensor:** ${[...metadata, ...planes].join(' | ')}`);
    } else {
      lines.push(`**Focal mechanism:** ${planes.join(' | ')}`);
    }
  }

  const failure = detail.ground_failure;
  if (failure) {
    lines.push(
      `**Ground failure:** ${formatGroundFailureHazard('Landslide', failure.landslide_alert, failure.landslide)} | ` +
        `${formatGroundFailureHazard('Liquefaction', failure.liquefaction_alert, failure.liquefaction)}`,
    );
  }

  const origin = detail.origin;
  if (origin) {
    lines.push(
      `**Origin quality:** Azimuthal gap: ${detailValue(origin.azimuthal_gap_deg, '°')} | ` +
        `Stations used: ${detailValue(origin.num_stations_used)} | ` +
        `Horizontal error: ${detailValue(origin.horizontal_error_km, ' km')} | ` +
        `Depth error: ${detailValue(origin.depth_error_km, ' km')} | ` +
        (origin.depth_type ? `Depth type: ${literalText(origin.depth_type)} | ` : '') +
        `Review status: ${detailValue(origin.review_status)}`,
    );
  }

  const fault = detail.finite_fault;
  if (fault) {
    lines.push(
      `**Finite fault:** Rupture length: ${detailValue(fault.rupture_length_km, ' km')} | ` +
        `Rupture width: ${detailValue(fault.rupture_width_km, ' km')}` +
        (fault.model_url ? ` | Model: ${link(fault.model_url)}` : ''),
    );
  }

  return lines;
}

/** Format a single earthquake event as markdown lines. Renders all schema fields for format-parity. */
export function formatEvent(event: EarthquakeEventOutput): string[] {
  const { title } = event;
  // An all-hash title would be parsed as the heading's closing sequence.
  const lines = needsJson(title)
    ? ['## Earthquake event', ...jsonBlock({ title })]
    : [`## ${/^#+$/.test(title) ? `\\${title}` : literalText(title)}`];
  lines.push(
    `**ID:** ${literalText(event.id)} | **Magnitude:** ${event.magnitude !== null ? event.magnitude : 'unknown'} (${literalText(event.magnitude_type)}) | **Depth:** ${event.depth_km !== null ? `${event.depth_km} km` : 'unknown'}`,
  );
  if (event.associated_ids)
    lines.push(`**Associated IDs:** ${event.associated_ids.map(literalText).join(', ')}`);
  lines.push(`**Place:** ${literalText(event.place)}`);
  if (event.event_type != null) {
    lines.push(
      `**Event type:** ${literalText(event.event_type)}` +
        (event.event_certainty != null
          ? ` (certainty: ${literalText(event.event_certainty)})`
          : ''),
    );
  } else if (event.event_certainty != null) {
    lines.push(`**Event certainty:** ${literalText(event.event_certainty)}`);
  }
  lines.push(`**Time:** ${literalText(event.time)} | **Updated:** ${literalText(event.updated)}`);
  lines.push(`**Location:** ${event.latitude}°, ${event.longitude}°`);

  // Provenance — review state plus whatever catalog/agency the source named.
  // A null status is rendered, never dropped: it means the source publishes none.
  const provenance = [`Status: ${event.status ?? 'not published by source'}`];
  if (event.source_catalog) provenance.push(`Catalog: ${literalText(event.source_catalog)}`);
  if (event.auth) provenance.push(`Agency: ${literalText(event.auth)}`);
  lines.push(`**Provenance:** ${provenance.join(' | ')}`);

  lines.push(
    `**PAGER Alert:** ${event.alert !== null ? event.alert.toUpperCase() : 'Not computed'}`,
  );
  // Render tsunami as its raw value so the linter's format-parity sentinel check passes
  lines.push(
    `**Tsunami flag:** ${
      event.tsunami === null
        ? 'not published by source'
        : `${event.tsunami}${event.tsunami !== 0 ? ' ⚠️ Large oceanic event — check tsunami.gov for actual alert status' : ''}`
    }`,
  );

  // Every impact field reaches content[]: present ones with their value, absent
  // ones collected into one "Not reported" segment so a fully sparse event reads
  // as a single line rather than four.
  const impactParts: string[] = [];
  const notReported: string[] = [];
  if (event.felt !== null) impactParts.push(`Felt by ${event.felt} (DYFI)`);
  else notReported.push('DYFI felt reports');
  if (event.mmi !== null) impactParts.push(`ShakeMap MMI: ${event.mmi}`);
  else notReported.push('ShakeMap MMI');
  if (event.cdi !== null) impactParts.push(`CDI: ${event.cdi}`);
  else notReported.push('CDI');
  if (event.significance !== null) impactParts.push(`Significance: ${event.significance}`);
  else notReported.push('significance');
  if (notReported.length > 0) impactParts.push(`Not reported: ${notReported.join(', ')}`);
  lines.push(`**Impact:** ${impactParts.join(' | ')}`);

  if (event.event_url) lines.push(`**USGS page:** ${link(event.event_url)}`);
  if (event.detail_url) lines.push(`**Detail URL:** ${link(event.detail_url)}`);

  return lines;
}

/** One contributed origin solution. */
export const EventOriginSchema = z
  .object({
    source: z.string().optional().describe('Network that contributed this origin product.'),
    event_id: z.string().optional().describe("Contributing network's ID for the event."),
    is_preferred: z.boolean().describe('True for the origin USGS prefers (listed first).'),
    time: z.string().optional().describe('ISO 8601 UTC origin time.'),
    latitude: z.number().optional().describe('Epicenter latitude, decimal degrees.'),
    longitude: z.number().optional().describe('Epicenter longitude, decimal degrees.'),
    depth_km: z.number().optional().describe('Hypocenter depth, km.'),
    depth_type: z
      .string()
      .optional()
      .describe(
        'How the depth was set, as published, e.g. "from location" or "operator assigned".',
      ),
    magnitude: z.number().optional().describe('Magnitude published with this origin.'),
    magnitude_type: z.string().optional().describe('Magnitude type, e.g. mww, mb, Mi.'),
    review_status: z.string().optional().describe('Review status as published by the network.'),
    evaluation_status: z.string().optional().describe('QuakeML evaluation status, e.g. final.'),
    num_stations_used: z.number().optional().describe('Stations used in the location.'),
    num_phases_used: z.number().optional().describe('Phases used in the location.'),
    azimuthal_gap_deg: z.number().optional().describe('Largest azimuthal gap, degrees.'),
    standard_error_s: z.number().optional().describe('RMS travel-time residual, seconds.'),
    minimum_distance_deg: z
      .number()
      .optional()
      .describe('Distance to the nearest station, degrees.'),
    horizontal_error_km: z.number().optional().describe('Horizontal location uncertainty, km.'),
    depth_error_km: z.number().optional().describe('Depth uncertainty, km.'),
  })
  .describe('One origin solution from an origin product.');

/** One event-level magnitude solution. */
export const EventMagnitudeSchema = z
  .object({
    type: z.string().optional().describe('Magnitude type, e.g. Mww, mb, Ml.'),
    value: z.number().optional().describe('Magnitude value.'),
    station_count: z.number().optional().describe('Stations contributing to this magnitude.'),
    evaluation_mode: z
      .string()
      .optional()
      .describe('QuakeML evaluation mode: manual or automatic.'),
    evaluation_status: z.string().optional().describe('QuakeML evaluation status, e.g. reviewed.'),
    agency: z.string().optional().describe('Agency that computed the magnitude.'),
    is_preferred: z.boolean().describe("True for the document's preferred magnitude."),
  })
  .describe('One event-level magnitude solution.');

/** One phase arrival on the preferred origin. */
export const EventArrivalSchema = z
  .object({
    network: z.string().optional().describe('SEED network code.'),
    station: z.string().optional().describe('SEED station code.'),
    location: z
      .string()
      .optional()
      .describe('SEED location code as published; "" and "--" both mean blank.'),
    channel: z.string().optional().describe('SEED channel code.'),
    phase: z.string().optional().describe('Phase name, e.g. P, Pn, S.'),
    time: z.string().optional().describe('ISO 8601 UTC pick time.'),
    time_residual_s: z.number().optional().describe('Travel-time residual, seconds.'),
    distance_deg: z.number().optional().describe('Epicentral distance, degrees.'),
    azimuth_deg: z.number().optional().describe('Azimuth from epicenter to station, degrees.'),
    time_weight: z.number().optional().describe('Weight of the arrival time in the location.'),
  })
  .describe('One phase arrival joined to its pick.');

const ForecastBinSchema = z
  .object({
    magnitude: z.number().describe('Minimum magnitude of this bin.'),
    probability: z
      .number()
      .describe('Probability (0–1) of at least one aftershock at or above it.'),
    count_median: z.number().optional().describe('Median expected count.'),
    count_p95_min: z.number().optional().describe('Lower bound of the 95% count range.'),
    count_p95_max: z.number().optional().describe('Upper bound of the 95% count range.'),
  })
  .describe('One magnitude bin.');

/** USGS Operational Aftershock Forecast. */
export const AftershockForecastSchema = z.object({
  advisory_window: z.string().describe('Window USGS headlines in its advisory, e.g. "1 Week".'),
  created: z.string().describe('ISO 8601 UTC time the forecast was issued.'),
  expires: z.string().describe('ISO 8601 UTC expiry of the forecast.'),
  next_update: z
    .string()
    .optional()
    .describe('ISO 8601 UTC time of the next scheduled update; absent once updates stop.'),
  windows: z
    .array(
      z
        .object({
          label: z.string().describe('Window label, e.g. "1 Day", "1 Week".'),
          start: z
            .string()
            .describe('ISO 8601 UTC window start (the forecast issue time, not now).'),
          end: z.string().describe('ISO 8601 UTC window end.'),
          above_mainshock: z
            .object({
              magnitude: z.number().describe('Mainshock magnitude.'),
              probability: z
                .number()
                .describe(
                  'Probability (0–1) of an aftershock at or above the mainshock magnitude.',
                ),
            })
            .optional()
            .describe(
              'Chance of an aftershock as large as the mainshock; absent when unpublished.',
            ),
          bins: z.array(ForecastBinSchema).describe('Magnitude bins in upstream order.'),
        })
        .describe('One forecast window.'),
    )
    .describe('Forecast windows in upstream order.'),
});

/** One PAGER loss estimate: its alert level and every probability bracket. */
const pagerEstimateSchema = (unit: string) =>
  z.object({
    level: z
      .string()
      .optional()
      .describe(
        'Alert level this estimate sets — "green", "yellow", "orange", or "red"; the event alert is the higher of the two estimates. Absent when unpublished.',
      ),
    bins: z
      .array(
        z
          .object({
            min: z.number().describe(`Lower bound, inclusive, in ${unit}.`),
            max: z.number().describe(`Upper bound, exclusive, in ${unit}.`),
            color: z
              .string()
              .optional()
              .describe('Alert color of this bracket. Absent when unpublished.'),
            probability: z
              .number()
              .describe('Probability (0–1) that the outcome falls in this bracket.'),
          })
          .describe('One probability bracket.'),
      )
      .describe('Every bracket in upstream order.'),
  });

/** USGS PAGER loss estimates and population exposure. */
export const PagerEstimatesSchema = z.object({
  version_updated: z
    .string()
    .optional()
    .describe('ISO 8601 UTC timestamp when USGS published this PAGER version.'),
  alert_level: z
    .string()
    .optional()
    .describe(
      'Overall PAGER alert level published on this version — "green", "yellow", "orange", or "red". Absent when unpublished.',
    ),
  fatality: pagerEstimateSchema('deaths').describe('Estimated shaking-related fatalities.'),
  economic: pagerEstimateSchema('millions of USD').describe('Estimated economic losses.'),
  impact: z
    .array(z.string())
    .optional()
    .describe('PAGER impact statements in published order; absent when none is published.'),
  exposure: z
    .object({
      mmi: z
        .array(z.number())
        .describe('Modified Mercalli intensity of each column, in published order.'),
      population: z
        .array(z.number())
        .describe('Estimated people exposed at each intensity, all areas combined.'),
      countries: z
        .array(
          z
            .object({
              country_code: z
                .string()
                .describe(
                  'Country or region code as PAGER publishes it. XF means California, EU means Central/Eastern United States, WU means Western United States, and UK marks areas assigned to no country. The United Kingdom is GB.',
                ),
              country_name: z
                .string()
                .optional()
                .describe('Meaning of a PAGER-specific code. Present for XF, EU, WU, and UK.'),
              population: z
                .array(z.number())
                .describe('Estimated people exposed at each intensity in this country or region.'),
            })
            .describe('One country or region row.'),
        )
        .describe(
          'Every country or region row in published order, all-zero rows included; empty when PAGER lists none.',
        ),
    })
    .describe('Estimated population exposed to each shaking intensity.'),
});

/** One published PAGER version summary in the chronological version timeline. */
export const PagerVersionSummarySchema = z
  .object({
    version_updated: z
      .string()
      .optional()
      .describe('ISO 8601 UTC timestamp when USGS published this PAGER version.'),
    alert_level: z
      .string()
      .optional()
      .describe(
        'PAGER alert level published on this version — "pending", "green", "yellow", "orange", or "red". Absent when unpublished.',
      ),
  })
  .describe('One PAGER version in chronological order.');

/** Chronological PAGER version history (oldest first), returned when `pager_version` is `"all"`. */
export const PagerVersionsSchema = z.array(PagerVersionSummarySchema);

/** One place intensity row from a USGS DYFI `cdi_zip.txt` file. */
const DyfiPlaceSchema = z
  .object({
    place: z
      .string()
      .describe('Formatted place label ("City, Region, Country" or "City, State ZIP").'),
    cdi: z.number().describe('Community Decimal Intensity (0–12) for this place.'),
    responses: z.number().describe('Number of DYFI felt reports from this place.'),
    distance_km: z.number().describe('Hypocentral distance from the earthquake, in kilometers.'),
    latitude: z.number().describe('Place latitude in decimal degrees.'),
    longitude: z.number().describe('Place longitude in decimal degrees.'),
    std_dev: z
      .number()
      .optional()
      .describe('Standard deviation of the CDI estimate; absent when unpublished.'),
    suspect: z
      .literal(true)
      .optional()
      .describe('True when USGS flagged the row as suspect; absent when not flagged.'),
  })
  .describe('One DYFI intensity row.');

/** Per-place DYFI intensities from `cdi_zip.txt`, sorted by CDI descending. */
export const DyfiPlacesSchema = z.object({
  place_count: z.number().describe('Total number of places in this table.'),
  places: z.array(DyfiPlaceSchema).describe('Every place row, sorted by CDI descending.'),
});

/** A requested include group the response does not carry. */
export const UnavailableIncludeSchema = z
  .object({
    group: z.enum(EVENT_INCLUDE_GROUPS).describe('The requested group.'),
    reason: z
      .enum(['not_published', 'fetch_failed'])
      .describe(
        'not_published: the event has no product for it, or its product lacks the files the group reads. fetch_failed: the product exists but could not be fetched or parsed.',
      ),
  })
  .describe('One requested group that was not returned.');

type EventOrigin = z.infer<typeof EventOriginSchema>;
type EventMagnitude = z.infer<typeof EventMagnitudeSchema>;
type EventArrival = z.infer<typeof EventArrivalSchema>;
type AftershockForecastOutput = z.infer<typeof AftershockForecastSchema>;
type PagerEstimatesOutput = z.infer<typeof PagerEstimatesSchema>;
type PagerVersionSummaryOutput = z.infer<typeof PagerVersionSummarySchema>;
type DyfiPlacesOutput = z.infer<typeof DyfiPlacesSchema>;
type UnavailableInclude = z.infer<typeof UnavailableIncludeSchema>;

/** The include groups of an event lookup, as `format()` receives them. */
interface EventIncludesOutput {
  aftershock_forecast?: AftershockForecastOutput | undefined;
  arrivals?: EventArrival[] | undefined;
  dyfi_places?: DyfiPlacesOutput | undefined;
  magnitudes?: EventMagnitude[] | undefined;
  origins?: EventOrigin[] | undefined;
  pager?: PagerEstimatesOutput | undefined;
  pager_versions?: PagerVersionSummaryOutput[] | undefined;
  unavailable_includes?: UnavailableInclude[] | undefined;
}

/** Escape what would end or split a Markdown table cell. */
function cell(value: string | number | undefined): string {
  return value === undefined ? '' : literalText(value);
}

function arrivalCells(arrival: EventArrival): (string | number | undefined)[] {
  return [
    arrival.network,
    arrival.station,
    arrival.location,
    arrival.channel,
    arrival.phase,
    arrival.time,
    arrival.time_residual_s,
    arrival.distance_deg,
    arrival.azimuth_deg,
    arrival.time_weight,
  ];
}

/** `label: value` segments for the values present, joined into one line. */
function segments(parts: [string, string | number | undefined, string?][]): string {
  return parts
    .flatMap(([label, value, unit = '']) =>
      value === undefined ? [] : [`${label}: ${literalText(value)}${unit}`],
    )
    .join(' | ');
}

function formatOrigin(origin: EventOrigin): string {
  const name = literalText(origin.event_id ?? 'origin');
  const tags = [
    origin.source ? `source ${literalText(origin.source)}` : undefined,
    origin.is_preferred ? 'preferred' : undefined,
  ].filter((tag) => tag != null);
  const head = `- **${name}**${tags.length > 0 ? ` (${tags.join(', ')})` : ''}`;
  const location =
    origin.latitude !== undefined || origin.longitude !== undefined
      ? `${origin.latitude ?? '?'}°, ${origin.longitude ?? '?'}°`
      : undefined;
  const body = segments([
    ['Time', origin.time],
    ['Location', location],
    ['Depth', origin.depth_km, ' km'],
    ['Depth type', origin.depth_type],
    ['Magnitude', origin.magnitude],
    ['Magnitude type', origin.magnitude_type],
    ['Review status', origin.review_status],
    ['Evaluation status', origin.evaluation_status],
    ['Stations used', origin.num_stations_used],
    ['Phases used', origin.num_phases_used],
    ['Azimuthal gap', origin.azimuthal_gap_deg, '°'],
    ['Standard error', origin.standard_error_s, ' s'],
    ['Minimum distance', origin.minimum_distance_deg, '°'],
    ['Horizontal error', origin.horizontal_error_km, ' km'],
    ['Depth error', origin.depth_error_km, ' km'],
  ]);
  return body ? `${head}: ${body}` : head;
}

function formatMagnitude(magnitude: EventMagnitude): string {
  const name = [magnitude.type, magnitude.value]
    .filter((part) => part !== undefined)
    .map(literalText)
    .join(' ');
  const head = `- **${name || 'magnitude'}**${magnitude.is_preferred ? ' (preferred)' : ''}`;
  const body = segments([
    ['Stations', magnitude.station_count],
    ['Evaluation mode', magnitude.evaluation_mode],
    ['Evaluation status', magnitude.evaluation_status],
    ['Agency', magnitude.agency],
  ]);
  return body ? `${head}: ${body}` : head;
}

/** One PAGER estimate's brackets as a table, under a heading naming its unit. */
function formatPagerBins(title: string, estimate: PagerEstimatesOutput['fatality']): string[] {
  return [
    '',
    `**${title}**, each bracket from Min (inclusive) to Max (exclusive)`,
    '',
    '| Min | Max | Color | Probability |',
    '|---|---|---|---|',
    ...estimate.bins.map(
      (bin) => `| ${[bin.min, bin.max, bin.color, bin.probability].map(cell).join(' | ')} |`,
    ),
  ];
}

const UNAVAILABLE_TEXT: Record<UnavailableInclude['reason'], string> = {
  not_published:
    'no product for this group is published for this event, or its product lacks the files this group reads',
  fetch_failed: 'the product exists but could not be fetched or parsed',
};

/** Render the requested include groups as markdown lines — every entry, nothing summarized. */
export function formatEventIncludes(result: EventIncludesOutput): string[] {
  const lines: string[] = [];

  if (result.origins) {
    lines.push('', `### Origins (${result.origins.length})`, ...result.origins.map(formatOrigin));
  }

  if (result.magnitudes) {
    lines.push('', `### Magnitudes (${result.magnitudes.length})`);
    if (result.magnitudes.length === 0)
      lines.push('_The phase-data document lists no magnitudes._');
    lines.push(...result.magnitudes.map(formatMagnitude));
  }

  if (result.arrivals) {
    lines.push('', `### Arrivals (${result.arrivals.length}, preferred origin, nearest first)`);
    if (result.arrivals.length === 0) {
      lines.push('_The preferred origin lists no arrivals._');
    } else if (result.arrivals.some((arrival) => arrivalCells(arrival).some(needsJson))) {
      lines.push(...jsonBlock(result.arrivals));
    } else {
      lines.push(
        '| Network | Station | Location | Channel | Phase | Time (UTC) | Residual (s) | Distance (°) | Azimuth (°) | Time weight |',
        '|---|---|---|---|---|---|---|---|---|---|',
        ...result.arrivals.map((arrival) => `| ${arrivalCells(arrival).map(cell).join(' | ')} |`),
      );
    }
  }

  const forecast = result.aftershock_forecast;
  if (forecast) {
    lines.push(
      '',
      '### Aftershock forecast (USGS OAF)',
      segments([
        ['Advisory window', forecast.advisory_window],
        ['Created', forecast.created],
        ['Expires', forecast.expires],
        ['Next update', forecast.next_update],
      ]),
    );
    for (const window of forecast.windows) {
      const above = window.above_mainshock;
      lines.push(
        '',
        `**${literalText(window.label)}** (${literalText(window.start)} → ${literalText(window.end)})` +
          (above
            ? ` | Above mainshock (≥ M${above.magnitude}): probability ${above.probability}`
            : ''),
        '',
        '| Magnitude ≥ | Probability | Median count | 95% count min | 95% count max |',
        '|---|---|---|---|---|',
        ...window.bins.map(
          (bin) =>
            `| ${[bin.magnitude, bin.probability, bin.count_median, bin.count_p95_min, bin.count_p95_max].map(cell).join(' | ')} |`,
        ),
      );
    }
  }

  const pager = result.pager;
  if (pager) {
    lines.push('', '### PAGER loss estimates');
    if (
      needsJson(pager.version_updated) ||
      needsJson(pager.alert_level) ||
      pager.fatality.bins.some((bin) => needsJson(bin.color)) ||
      pager.economic.bins.some((bin) => needsJson(bin.color)) ||
      pager.exposure.countries.some((row) => needsJson(row.country_code))
    ) {
      lines.push(...jsonBlock(pager));
    } else {
      const pagerMeta = segments([
        ['Alert level', pager.alert_level],
        ['Version updated', pager.version_updated],
      ]);
      const { mmi, population, countries } = pager.exposure;
      lines.push(
        ...(pagerMeta ? [pagerMeta] : []),
        `Fatality alert: ${detailValue(pager.fatality.level)} | Economic alert: ${detailValue(pager.economic.level)}`,
        ...(pager.impact ?? []).map((statement) => `- ${literalText(statement)}`),
        ...formatPagerBins('Fatalities (deaths)', pager.fatality),
        ...formatPagerBins('Economic losses (millions of USD)', pager.economic),
        '',
        '**Population exposed by shaking intensity (MMI)**',
        '',
        `| Country or region | ${mmi.map((value) => `MMI ${value}`).join(' | ')} |`,
        `|---|${mmi.map(() => '---|').join('')}`,
        `| Total | ${population.map(cell).join(' | ')} |`,
        ...countries.map(({ country_code, country_name, population }) => {
          const label =
            country_name === undefined ? country_code : `${country_code} (${country_name})`;
          return `| ${[label, ...population].map(cell).join(' | ')} |`;
        }),
      );
      if (countries.length === 0) lines.push('', '_PAGER lists no country rows._');
    }
  }

  const pagerVersions = result.pager_versions;
  if (pagerVersions) {
    lines.push('', `### PAGER version history (${pagerVersions.length}, oldest first)`);
    if (pagerVersions.length === 0) {
      lines.push('_No PAGER versions are listed._');
    } else if (
      pagerVersions.some(
        (entry) => needsJson(entry.version_updated) || needsJson(entry.alert_level),
      )
    ) {
      lines.push(...jsonBlock(pagerVersions));
    } else {
      lines.push(
        '| Version updated (UTC) | Alert level |',
        '|---|---|',
        ...pagerVersions.map(
          (entry) => `| ${[entry.version_updated, entry.alert_level].map(cell).join(' | ')} |`,
        ),
      );
    }
  }

  const dyfiPlaces = result.dyfi_places;
  if (dyfiPlaces) {
    lines.push('', `### DYFI intensities by place (${dyfiPlaces.place_count}, highest CDI first)`);
    if (dyfiPlaces.places.length === 0) {
      lines.push('_The DYFI file lists no place rows._');
    } else if (dyfiPlaces.places.some((row) => needsJson(row.place))) {
      lines.push(...jsonBlock(dyfiPlaces));
    } else {
      lines.push(
        '| Place | CDI | Responses | Distance (km) | Latitude | Longitude | Std dev | Suspect |',
        '|---|---|---|---|---|---|---|---|',
        ...dyfiPlaces.places.map(
          (row) =>
            `| ${[
              row.place,
              row.cdi,
              row.responses,
              row.distance_km,
              row.latitude,
              row.longitude,
              row.std_dev,
              row.suspect === undefined ? undefined : String(row.suspect),
            ]
              .map(cell)
              .join(' | ')} |`,
        ),
      );
    }
  }

  if (result.unavailable_includes) {
    lines.push(
      '',
      '### Unavailable includes',
      ...result.unavailable_includes.map(
        ({ group, reason }) => `- ${group}: ${reason} — ${UNAVAILABLE_TEXT[reason]}`,
      ),
    );
  }

  return lines;
}

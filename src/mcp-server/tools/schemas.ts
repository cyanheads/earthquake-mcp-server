/**
 * @fileoverview Shared Zod schemas for earthquake event output fields used across tool definitions.
 * @module mcp-server/tools/schemas
 */

import { z } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline, markdownLink } from '@cyanheads/mcp-ts-core/utils';
import { EVENT_INCLUDE_GROUPS, SLIP_CUTOFF_UTC } from '@/services/usgs/types.js';

/** Present only when one or more EMSC felt-report lookups failed. */
export const FeltReportsUnavailableSchema = z
  .boolean()
  .optional()
  .describe(
    'True when EMSC felt-report counts could not be retrieved for some or all events. Retry for missing counts.',
  );

/** Zod schema for a normalized earthquake event returned by feeds and search results. */
export const EarthquakeEventSchema = z.object({
  id: z.string().describe('USGS or EMSC event identifier.'),
  title: z.string().describe('Event summary, e.g. "M 6.0 - Hawaii".'),
  magnitude: z
    .number()
    .nullable()
    .describe('Preferred magnitude; null if not computed (title: "M ?").'),
  magnitude_type: z
    .string()
    .describe('Magnitude type (ml, mww, mw, mb, etc.); "unknown" if unpublished.'),
  time: z.string().describe('ISO 8601 UTC origin time.'),
  updated: z.string().describe('ISO 8601 UTC time this record was last updated.'),
  place: z.string().describe('Nearest named location.'),
  latitude: z.number().describe('Epicenter latitude in decimal degrees.'),
  longitude: z.number().describe('Epicenter longitude in decimal degrees.'),
  depth_km: z.number().nullable().describe('Hypocenter depth in km; null if unmeasured.'),
  azimuthal_gap_deg: z
    .number()
    .optional()
    .describe('Largest station azimuth gap (degrees), USGS only.'),
  num_stations_used: z
    .number()
    .optional()
    .describe('Stations used to locate the event, USGS only.'),
  minimum_distance_deg: z
    .number()
    .optional()
    .describe('Distance to nearest station (degrees), USGS only.'),
  standard_error_s: z
    .number()
    .optional()
    .describe('RMS arrival-time residual (seconds), USGS only.'),
  product_types: z
    .array(z.string())
    .optional()
    .describe('USGS product names in source order, if published.'),
  emsc_felt_reports: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      'Felt reports submitted to EMSC-CSEM. Absent for USGS, unlisted events or failed lookups. Neither zero nor absence rules out shaking.',
    ),
  felt: z
    .number()
    .nullable()
    .describe(
      'Did You Feel It? report count; null if unreported or EMSC. Null does not mean unfelt.',
    ),
  cdi: z
    .number()
    .nullable()
    .describe('Maximum DYFI Community Decimal Intensity (0–12); null if uncomputed or EMSC.'),
  mmi: z
    .number()
    .nullable()
    .describe(
      'Strongest ShakeMap Modified Mercalli intensity modeled on land (1–12); shaking offshore can be stronger. Null if no ShakeMap, no intensity on land, or EMSC.',
    ),
  alert: z
    .enum(['green', 'yellow', 'orange', 'red'])
    .nullable()
    .describe('PAGER estimated impact; null without an assessment or for EMSC.'),
  tsunami: z
    .number()
    .nullable()
    .describe(
      'USGS tsunami flag: 1 for large oceanic events, 0 otherwise, null if unpublished (EMSC). The flag alone establishes neither a warning nor a tsunami. See earthquake_get_event detail.links for historical bulletins and NOAA tsunami.gov for current alerts.',
    ),
  significance: z
    .number()
    .nullable()
    .describe(
      'USGS significance (0–2000+) from magnitude, felt reports and PAGER; null if uncomputed or EMSC.',
    ),
  status: z
    .enum(['automatic', 'reviewed', 'deleted'])
    .nullable()
    .describe(
      'automatic (unverified), reviewed (analyst checked), or deleted. Null for EMSC or unreported USGS state means unverified and subject to revision.',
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
      'QuakeML class, including non-tectonic events in both catalogs. EMSC codes map to USGS names; unknown codes pass through. Certainty is separate. Omitted if unpublished.',
    ),
  event_certainty: z
    .enum(['known', 'suspected', 'unknown', 'unreported'])
    .optional()
    .describe(
      'EMSC certainty: known (asserted), suspected (unconfirmed), unknown, or unreported. Omitted for USGS or unrecognized EMSC codes.',
    ),
  event_url: z.string().optional().describe('USGS event page URL. Present for USGS events only.'),
  detail_url: z.string().optional().describe('Full GeoJSON detail URL from USGS list responses.'),
  associated_ids: z
    .array(z.string())
    .optional()
    .describe(
      'Other USGS network IDs in source order, if published. Accepted by earthquake_get_event.',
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

/** The nodal planes present in `[plane 1, plane 2]`, each labeled by its position. */
function formatNodalPlanes(
  planes: readonly (z.infer<typeof NodalPlaneSchema> | undefined)[],
): string[] {
  return planes.flatMap((plane, index) =>
    plane
      ? [
          `Nodal plane ${index + 1}: strike ${plane.strike}°, dip ${plane.dip}°, rake ${plane.rake}°`,
        ]
      : [],
  );
}

/** Per-hazard aggregate hazard and population exposure estimates from a `ground-failure` product. */
const GroundFailureHazardSchema = z.object({
  aggregate_hazard: z
    .number()
    .optional()
    .describe('Estimated area exposed to the hazard, in km²; 0 when no exposure is modeled.'),
  hazard_alert: z.string().optional().describe('Hazard alert: green, yellow, orange, or red.'),
  hazard_1std: z
    .tuple([z.number(), z.number()])
    .optional()
    .describe('One-standard-deviation exposed-area range [low, high], km², if published.'),
  population: z
    .number()
    .optional()
    .describe('Estimated population exposed to this hazard; 0 when no exposure is modeled.'),
  population_alert: z
    .string()
    .optional()
    .describe('Population alert: green, yellow, orange, or red.'),
  population_1std: z
    .tuple([z.number(), z.number()])
    .optional()
    .describe('One-standard-deviation population range [low, high], if published.'),
});

type GroundFailureHazardOutput = z.infer<typeof GroundFailureHazardSchema>;
const ProductVersionUpdatedSchema = z
  .string()
  .optional()
  .describe('Selected product publication time, ISO 8601 UTC.');

/** One fault segment of a finite-fault model, as USGS publishes it. */
const FiniteFaultSegmentSchema = z
  .object({
    strike: z.number().optional().describe('Segment strike, degrees clockwise from north.'),
    dip: z.number().optional().describe('Segment dip, degrees from horizontal.'),
    length_km: z
      .number()
      .optional()
      .describe(
        "USGS's published length of this segment along strike, km; smaller than its model plane.",
      ),
    width_km: z
      .number()
      .optional()
      .describe(
        "USGS's published width of this segment down dip, km; smaller than its model plane.",
      ),
  })
  .describe('One fault segment, with the values USGS published for it.');

/** Fields every finite-fault model carries, the first one and each in `other_models`. */
const finiteFaultModelFields = {
  version_updated: ProductVersionUpdatedSchema,
  max_slip_m: z
    .number()
    .optional()
    .describe(
      `Peak displacement on one modeled patch in metres. Only shown for products updated from ${SLIP_CUTOFF_UTC} onward because older values can disagree with the model file.`,
    ),
  top_depth_km: z
    .number()
    .optional()
    .describe(
      'Depth to the top of the model grid (Htop) in km. This does not establish how close rupture came to the surface.',
    ),
  magnitude: z
    .number()
    .optional()
    .describe(
      "Magnitude derived from this model, which can differ from the event's preferred magnitude.",
    ),
  magnitude_type: z.string().optional().describe('Magnitude scale of this model, e.g. Mw.'),
  review_status: z.string().optional().describe('Review state of this model.'),
  plane_length_km: z
    .number()
    .optional()
    .describe(
      "Length along strike of segment 1's model plane, km: the grid USGS inverted over, larger than the area that slipped. Not a rupture length.",
    ),
  plane_width_km: z
    .number()
    .optional()
    .describe(
      "Width down dip of segment 1's model plane, km: the grid USGS inverted over, larger than the area that slipped.",
    ),
  segments: z
    .array(FiniteFaultSegmentSchema)
    .optional()
    .describe(
      'Fault segments in USGS order, from segment 1 through the last numbered field within both the declared segment count and the number of properties on the model. Empty entries preserve positions with no usable angles or dimensions. Segments can lie end to end or stack down dip, so never sum their lengths or widths.',
    ),
  model_url: z.string().optional().describe('URL of the finite-fault model file.'),
};

type FiniteFaultModelOutput = z.infer<z.ZodObject<typeof finiteFaultModelFields>>;

const EventTextField = z
  .string()
  .describe(
    'Plain text, trimmed with normalized line endings. In converted HTML, blank lines separate headings and paragraphs. Unordered items start with "- " and ordered items with numbers ("1. ", "2. ", …). Superscript letters and digits start with "^". Link and image URLs follow their text in parentheses.',
  );

/** One USGS text product's text, with the version it came from. */
export const EventTextSchema = z.object({
  text: EventTextField,
  version_updated: ProductVersionUpdatedSchema,
  review_status: z
    .string()
    .optional()
    .describe('Review state published for this text, e.g. "Reviewed".'),
});

type EventTextOutput = z.infer<typeof EventTextSchema>;

const ImpactStatementSchema = EventTextSchema.pick({ text: true, version_updated: true });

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
      version_updated: ProductVersionUpdatedSchema,
      review_status: z
        .string()
        .optional()
        .describe('Review state published for this PAGER version.'),
      report_url: z
        .string()
        .optional()
        .describe('URL of the PAGER one-page PDF summary of estimated impact.'),
    })
    .optional()
    .describe(
      'PAGER alert, revision and report. Request the pager include for fatality and economic-loss brackets and population exposure.',
    ),
  shakemap: z
    .object({
      version_updated: ProductVersionUpdatedSchema,
      version: z.number().int().optional().describe('ShakeMap revision number.'),
      review_status: z.string().optional().describe('Review state published for this ShakeMap.'),
      process_time: z.string().optional().describe('ShakeMap processing time, ISO 8601 UTC.'),
      code_version: z.string().optional().describe('ShakeMap software version.'),
      max_mmi: z
        .number()
        .optional()
        .describe(
          'Strongest modeled shaking intensity on land (Modified Mercalli); shaking offshore can be stronger.',
        ),
      max_pga: z
        .number()
        .optional()
        .describe(
          'Strongest modeled peak ground acceleration on land, g (fraction of standard gravity); shaking offshore can be stronger.',
        ),
      max_pgv: z
        .number()
        .optional()
        .describe(
          'Strongest modeled peak ground velocity on land, cm/s; shaking offshore can be stronger.',
        ),
      intensity_map_url: z
        .string()
        .optional()
        .describe('URL of the rendered ShakeMap intensity map image.'),
    })
    .optional()
    .describe('ShakeMap modeled ground motion, if available.'),
  dyfi: z
    .object({
      version_updated: ProductVersionUpdatedSchema,
      responses: z.number().optional().describe('Public DYFI (Did You Feel It?) report count.'),
      max_cdi: z
        .number()
        .optional()
        .describe('Maximum Community Decimal Intensity derived from those reports (0–12 scale).'),
      map_url: z.string().optional().describe('URL of the rendered DYFI intensity map image.'),
    })
    .optional()
    .describe('Felt-report summary, if available.'),
  moment_tensor: z
    .object({
      version_updated: ProductVersionUpdatedSchema.describe(
        'Preferred tensor publication time, ISO 8601 UTC. Absent for focal-only solutions.',
      ),
      scalar_moment_nm: z.number().optional().describe('Scalar seismic moment, newton-metres.'),
      derived_depth_km: z.number().optional().describe('Moment-tensor centroid depth, km.'),
      magnitude: z.number().optional().describe('Magnitude from the preferred moment tensor.'),
      magnitude_type: z.string().optional().describe('Preferred moment-tensor magnitude type.'),
      percent_double_couple: z
        .number()
        .optional()
        .describe(
          'Double-couple share of the preferred tensor, as published. Usually a 0–1 fraction. Read values above 1 as percentages.',
        ),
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
          version_updated: ProductVersionUpdatedSchema,
        })
        .optional()
        .describe('Product supplying the returned nodal plane or planes.'),
    })
    .optional()
    .describe(
      'Focal mechanism, if available. Request the moment_tensors include for every contributed tensor.',
    ),
  ground_failure: z
    .object({
      version_updated: ProductVersionUpdatedSchema,
      shakemap_version: z
        .number()
        .int()
        .optional()
        .describe('ShakeMap revision used for this ground-failure estimate.'),
      rupture_warning: z
        .boolean()
        .optional()
        .describe('Whether the ground-failure product carries a rupture warning.'),
      landslide_alert: z
        .string()
        .optional()
        .describe('Landslide alert: higher of hazard and population alerts (green to red).'),
      landslide: GroundFailureHazardSchema.optional().describe(
        'Landslide area and population exposure, if estimated.',
      ),
      liquefaction_alert: z
        .string()
        .optional()
        .describe('Liquefaction alert: higher of hazard and population alerts (green to red).'),
      liquefaction: GroundFailureHazardSchema.optional().describe(
        'Liquefaction area and population exposure, if estimated.',
      ),
    })
    .optional()
    .describe('Landslide and liquefaction alerts and estimates, if available.'),
  origin: z
    .object({
      version_updated: ProductVersionUpdatedSchema,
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
          'Depth method as published. "Operator assigned" means fixed; "from location" means solved.',
        ),
      review_status: z
        .string()
        .optional()
        .describe('Origin review state published by its network.'),
    })
    .optional()
    .describe('Preferred origin location quality, if available.'),
  finite_fault: z
    .object({
      ...finiteFaultModelFields,
      other_models: z
        .array(
          z
            .object({
              code: z
                .string()
                .optional()
                .describe('USGS product code of this model, e.g. "us6000slss_2".'),
              ...finiteFaultModelFields,
            })
            .describe('One further finite-fault model, with the same fields as the first.'),
        )
        .optional()
        .describe(
          'Every further finite-fault model USGS filed for the event, in USGS order; absent when it filed one.',
        ),
    })
    .optional()
    .describe(
      'Finite-fault slip model for large events, if available: the first model USGS lists, with any others in other_models.',
    ),
  notices: z
    .array(EventTextSchema.describe('One USGS notice.'))
    .optional()
    .describe(
      "USGS's notices about the event, in USGS order: what it was (explosion, landslide, sonic boom), a location or magnitude caveat, or a related event.",
    ),
  observed_impact: ImpactStatementSchema.extend({
    other_statements: z
      .array(ImpactStatementSchema.describe('One further reported impact.'))
      .optional()
      .describe(
        'Further distinct inline statements in USGS order. Reports may disagree. Compare their update times before quoting figures.',
      ),
  })
    .optional()
    .describe(
      "First nonblank USGS impact statement and any other distinct reports, separate from PAGER's estimates.",
    ),
  sequence: z
    .object({
      type: z.string().optional().describe('Published sequence type.'),
      start: z
        .string()
        .optional()
        .describe('USGS sequence window start, ISO 8601 UTC. Can precede the mainshock.'),
      end: z
        .string()
        .optional()
        .describe(
          'USGS sequence window end, ISO 8601 UTC. Can precede the product update or extend into the future.',
        ),
      region: z
        .object({
          latitude: z.number().describe('Circle center latitude in decimal degrees.'),
          longitude: z.number().describe('Circle center longitude in decimal degrees.'),
          radius_km: z.number().describe('Sequence search radius in kilometres.'),
        })
        .optional()
        .describe(
          'USGS catalog search circle for earthquake_count_events and earthquake_search_events. It describes neither rupture extent nor felt area.',
        ),
      review_status: z.string().optional().describe('Review state of the sequence product.'),
      version_updated: ProductVersionUpdatedSchema,
    })
    .optional()
    .describe(
      'USGS event sequence. Use each aftershock forecast’s own region and window for forecast comparisons.',
    ),
  links: z
    .array(
      z
        .object({
          text: z.string().describe('Published link label.'),
          url: z.string().describe('HTTP or HTTPS destination attached to the event.'),
          source: z.string().optional().describe('Network that contributed the link.'),
          version_updated: ProductVersionUpdatedSchema,
        })
        .describe('One USGS event link with its product metadata.'),
    )
    .optional()
    .describe(
      'USGS impact links followed by general links, including historical tsunami bulletins. The product update can differ from the bulletin issue time. Check tsunami.gov for current alerts.',
    ),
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

/** GFM also autolinks bare URLs and email addresses after CommonMark escaping. */
export function literalFilterText(value: string | number): string {
  return literalText(value).replace(/@|:(?=\/\/)|(?<=www)\./gi, '\\$&');
}

/** Keep applied filters literal in the search and count Markdown trailers. */
export function renderQueryEcho(
  query?: Readonly<Record<string, string | number | undefined>>,
): string {
  const fields = Object.entries(query ?? {}).flatMap(([key, value]) =>
    value === undefined ? [] : [`${key}=${literalFilterText(value)}`],
  );
  return `**Query echo:** ${fields.join(' · ')}`;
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

/** Render a finite-fault model's plane, each segment in USGS order, and its provenance. */
function formatFiniteFaultModel(model: FiniteFaultModelOutput): string {
  const parts = [
    `Model plane (segment 1): length ${detailValue(model.plane_length_km, ' km')}, width ${detailValue(model.plane_width_km, ' km')}`,
    ...(model.segments ?? []).map((segment, index) => {
      const values = [
        segment.strike !== undefined ? `strike ${segment.strike}°` : undefined,
        segment.dip !== undefined ? `dip ${segment.dip}°` : undefined,
        segment.length_km !== undefined ? `length ${segment.length_km} km` : undefined,
        segment.width_km !== undefined ? `width ${segment.width_km} km` : undefined,
      ].filter((value) => value !== undefined);
      return `Segment ${index + 1}: ${values.length > 0 ? values.join(', ') : 'angles and dimensions unknown'}`;
    }),
  ];
  const metadata = segments([
    ['Peak slip', model.max_slip_m, ' m'],
    ['Model top depth', model.top_depth_km, ' km'],
    ['Model magnitude', model.magnitude],
    ['Magnitude type', model.magnitude_type],
    ['Review status', model.review_status],
    ['Updated', model.version_updated],
  ]);
  if (metadata) parts.push(metadata);
  if (model.model_url) parts.push(`Model: ${link(model.model_url)}`);
  return parts.join(' | ');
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
    hazardParts.push(`aggregate hazard: ${estimate.aggregate_hazard} km²`);
  }
  if (estimate.hazard_alert !== undefined) {
    hazardParts.push(`hazard alert: ${literalText(estimate.hazard_alert)}`);
  }
  if (estimate.hazard_1std !== undefined) {
    hazardParts.push(`hazard 1-std: ${estimate.hazard_1std[0]} to ${estimate.hazard_1std[1]} km²`);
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
        (pager.review_status ? ` | Review status: ${literalText(pager.review_status)}` : '') +
        (pager.report_url ? ` | Report: ${link(pager.report_url)}` : ''),
    );
  }

  const shakemap = detail.shakemap;
  if (shakemap) {
    lines.push(
      `**ShakeMap:** Max MMI on land: ${detailValue(shakemap.max_mmi)} | ` +
        `Max PGA on land: ${detailValue(shakemap.max_pga, ' g')} | ` +
        `Max PGV on land: ${detailValue(shakemap.max_pgv, ' cm/s')}` +
        (shakemap.version !== undefined ? ` | Revision: ${shakemap.version}` : '') +
        (shakemap.version_updated ? ` | Updated: ${literalText(shakemap.version_updated)}` : '') +
        (shakemap.process_time ? ` | Processed: ${literalText(shakemap.process_time)}` : '') +
        (shakemap.review_status ? ` | Review status: ${literalText(shakemap.review_status)}` : '') +
        (shakemap.code_version ? ` | Code version: ${literalText(shakemap.code_version)}` : '') +
        (shakemap.intensity_map_url ? ` | Intensity map: ${link(shakemap.intensity_map_url)}` : ''),
    );
  }

  const dyfi = detail.dyfi;
  if (dyfi) {
    lines.push(
      `**DYFI:** Responses: ${detailValue(dyfi.responses)} | ` +
        `Max CDI: ${detailValue(dyfi.max_cdi)}` +
        (dyfi.version_updated ? ` | Updated: ${literalText(dyfi.version_updated)}` : '') +
        (dyfi.map_url ? ` | Map: ${link(dyfi.map_url)}` : ''),
    );
  }

  const tensor = detail.moment_tensor;
  if (tensor) {
    const planes = formatNodalPlanes([tensor.nodal_plane_1, tensor.nodal_plane_2]);
    const provenance = tensor.nodal_planes_from;
    if (provenance) {
      const attribution: string[] = [provenance.product];
      if (provenance.source !== undefined)
        attribution.push(`source: ${literalText(provenance.source)}`);
      if (provenance.code !== undefined) attribution.push(`code: ${literalText(provenance.code)}`);
      if (provenance.version_updated !== undefined)
        attribution.push(`updated: ${literalText(provenance.version_updated)}`);
      planes.push(`Nodal planes from: ${attribution.join(' / ')}`);
    }
    const hasTensorMetadata =
      tensor.scalar_moment_nm !== undefined ||
      tensor.derived_depth_km !== undefined ||
      tensor.magnitude !== undefined ||
      tensor.magnitude_type !== undefined ||
      tensor.percent_double_couple !== undefined ||
      tensor.source !== undefined ||
      tensor.version_updated !== undefined;
    if (hasTensorMetadata || provenance?.product !== 'focal-mechanism') {
      const metadata = [
        `Scalar moment: ${detailValue(tensor.scalar_moment_nm, ' N·m')}`,
        `Derived depth: ${detailValue(tensor.derived_depth_km, ' km')}`,
      ];
      if (tensor.magnitude !== undefined) metadata.push(`Magnitude: ${tensor.magnitude}`);
      if (tensor.magnitude_type !== undefined)
        metadata.push(`Magnitude type: ${literalText(tensor.magnitude_type)}`);
      if (tensor.percent_double_couple !== undefined) {
        metadata.push(`Double-couple: ${tensor.percent_double_couple}`);
      }
      if (tensor.source !== undefined)
        metadata.push(`Tensor source: ${literalText(tensor.source)}`);
      if (tensor.version_updated !== undefined)
        metadata.push(`Updated: ${literalText(tensor.version_updated)}`);
      lines.push(`**Moment tensor:** ${[...metadata, ...planes].join(' | ')}`);
    } else {
      lines.push(`**Focal mechanism:** ${planes.join(' | ')}`);
    }
  }

  const failure = detail.ground_failure;
  if (failure) {
    lines.push(
      `**Ground failure:** ${formatGroundFailureHazard('Landslide', failure.landslide_alert, failure.landslide)} | ` +
        `${formatGroundFailureHazard('Liquefaction', failure.liquefaction_alert, failure.liquefaction)}` +
        (failure.version_updated ? ` | Updated: ${literalText(failure.version_updated)}` : '') +
        (failure.shakemap_version !== undefined
          ? ` | ShakeMap revision: ${failure.shakemap_version}`
          : '') +
        (failure.rupture_warning !== undefined
          ? ` | Rupture warning: ${failure.rupture_warning}`
          : ''),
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
        `Review status: ${detailValue(origin.review_status)}` +
        (origin.version_updated ? ` | Updated: ${literalText(origin.version_updated)}` : ''),
    );
  }

  const fault = detail.finite_fault;
  if (fault) {
    lines.push(`**Finite fault:** ${formatFiniteFaultModel(fault)}`);
    for (const model of fault.other_models ?? []) {
      lines.push(
        `**Other finite-fault model:** ${model.code !== undefined ? `Code: ${literalText(model.code)} | ` : ''}${formatFiniteFaultModel(model)}`,
      );
    }
  }

  const sequence = detail.sequence;
  if (sequence) {
    const meta = segments([
      ['Type', sequence.type],
      ['Start', sequence.start],
      ['End', sequence.end],
      ['Latitude', sequence.region?.latitude, '°'],
      ['Longitude', sequence.region?.longitude, '°'],
      ['Radius', sequence.region?.radius_km, ' km'],
      ['Review status', sequence.review_status],
      ['Updated', sequence.version_updated],
    ]);
    lines.push(`**USGS sequence:** ${meta}`);
  }
  if (detail.links) {
    lines.push('', '**USGS event links**', '');
    for (const entry of detail.links) {
      const meta = segments([
        ['Source', entry.source],
        ['Updated', entry.version_updated],
      ]);
      lines.push(`- ${markdownLink(entry.text, entry.url)}${meta ? ` (${meta})` : ''}`);
    }
    lines.push('');
  }
  if (detail.notices) lines.push(...formatTexts('USGS notice', detail.notices));
  if (detail.observed_impact) {
    lines.push(
      ...formatTexts('Observed impact (reported, not PAGER estimates)', [
        detail.observed_impact,
        ...(detail.observed_impact.other_statements ?? []),
      ]),
    );
  }

  return lines;
}

/**
 * Each USGS text as a paragraph of its own under a label line carrying its version, so a
 * CommonMark or GFM parse reads the text back exactly: a GFM autolink would run a URL that
 * ends a line on through the hard break's backslash.
 */
function formatTexts(label: string, entries: readonly EventTextOutput[]): string[] {
  return entries.flatMap((entry, index) => {
    const meta = segments([
      ['Updated', entry.version_updated],
      ['Review status', entry.review_status],
    ]);
    const name = entries.length > 1 ? `${label} ${index + 1} of ${entries.length}` : label;
    return ['', `**${name}**${meta ? ` (${meta})` : ''}`, '', literalFilterText(entry.text)];
  });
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
  const quality = segments([
    ['Azimuthal gap', event.azimuthal_gap_deg, '°'],
    ['Stations used', event.num_stations_used],
    ['Nearest station', event.minimum_distance_deg, '°'],
    ['RMS residual', event.standard_error_s, ' s'],
  ]);
  if (quality) lines.push(`**Location quality:** ${quality}`);
  if (event.product_types)
    lines.push(`**USGS products:** ${event.product_types.map(literalText).join(', ')}`);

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
  if (event.emsc_felt_reports !== undefined)
    impactParts.push(`EMSC-CSEM felt reports: ${event.emsc_felt_reports}`);
  if (event.felt !== null) impactParts.push(`DYFI reports: ${event.felt}`);
  else notReported.push('DYFI felt reports');
  if (event.mmi !== null) impactParts.push(`ShakeMap MMI on land: ${event.mmi}`);
  else notReported.push('ShakeMap MMI on land');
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
    source: z.string().optional().describe('Origin contributor network.'),
    event_id: z.string().optional().describe("Contributing network's ID for the event."),
    is_preferred: z.boolean().describe('True for the preferred origin, listed first.'),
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
    magnitude_error: z
      .number()
      .optional()
      .describe('Uncertainty of magnitude as published, magnitude units.'),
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
  .describe('Contributed origin solution.');

/** One event-level magnitude solution. */
export const EventMagnitudeSchema = z
  .object({
    type: z.string().optional().describe('Magnitude type, e.g. Mww, mb, Ml.'),
    value: z.number().optional().describe('Magnitude value.'),
    uncertainty: z
      .number()
      .optional()
      .describe(
        'Uncertainty of value as published, magnitude units. One without confidence_level is not directly comparable with one that has it.',
      ),
    confidence_level: z.number().optional().describe('Confidence level of uncertainty, percent.'),
    station_count: z.number().optional().describe('Stations used for this magnitude.'),
    evaluation_mode: z
      .string()
      .optional()
      .describe('QuakeML evaluation mode: manual or automatic.'),
    evaluation_status: z.string().optional().describe('QuakeML evaluation status, e.g. reviewed.'),
    agency: z.string().optional().describe('Magnitude contributor agency.'),
    is_preferred: z.boolean().describe("True for the document's preferred magnitude."),
  })
  .describe('One event-level magnitude solution.');

/** One contributed moment-tensor solution. */
export const EventMomentTensorSchema = z
  .object({
    source: z.string().optional().describe('Filing network on USGS or source catalog on EMSC.'),
    solution_source: z
      .string()
      .optional()
      .describe(
        'Who computed the solution, as published (e.g. us, gcmt, NC); can differ from source.',
      ),
    code: z
      .string()
      .optional()
      .describe('Product code. One solution can be filed under two codes; both rows are kept.'),
    is_preferred: z
      .boolean()
      .describe(
        'True for a tensor marked preferred. On USGS the preferred product supplies detail.moment_tensor.',
      ),
    magnitude: z.number().optional().describe('Magnitude derived from this tensor.'),
    magnitude_type: z
      .string()
      .optional()
      .describe('Derived magnitude type as published, e.g. Mww, Mwc, Mwb, Mwr, Mw.'),
    derived_depth_km: z.number().optional().describe('Centroid depth of this solution, km.'),
    scalar_moment_nm: z.number().optional().describe('Scalar seismic moment, newton-metres.'),
    percent_double_couple: z
      .number()
      .optional()
      .describe(
        'EMSC reports a percentage converted here to a 0–1 fraction. USGS values are as published, usually a 0–1 fraction. Read values above 1 as percentages.',
      ),
    nodal_plane_1: NodalPlaneSchema.optional().describe(
      'First nodal plane, if strike, dip, and rake are all published; either plane may be the fault.',
    ),
    nodal_plane_2: NodalPlaneSchema.optional().describe(
      'Second nodal plane, if strike, dip, and rake are all published.',
    ),
    review_status: z.string().optional().describe('Review status as published, e.g. reviewed.'),
    version_updated: z.string().optional().describe('Product publication time, ISO 8601 UTC.'),
  })
  .describe('One contributed moment-tensor solution.');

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
    time_weight: z.number().optional().describe('Arrival-time weight in the location solution.'),
  })
  .describe('Phase arrival joined to its pick.');

const ForecastBinSchema = z
  .object({
    magnitude: z.number().describe('Minimum magnitude for this bin.'),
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
  advisory_window: z.string().describe('Advisory headline window, e.g. "1 Week".'),
  created: z.string().describe('Issue time, ISO 8601 UTC.'),
  expires: z.string().describe('Expiry, ISO 8601 UTC.'),
  model: z.string().optional().describe('Published model name.'),
  observed: z
    .array(
      z
        .object({
          magnitude: z.number().describe('Minimum observed magnitude.'),
          count: z
            .number()
            .int()
            .nonnegative()
            .describe('Observed count at or above the threshold.'),
        })
        .describe('Observed threshold and count.'),
    )
    .optional()
    .describe('Observation counts in source order.'),
  region: z
    .object({
      latitude: z.number().describe('Center latitude in decimal degrees.'),
      longitude: z.number().describe('Center longitude in decimal degrees.'),
      radius_km: z.number().describe('Forecast radius in kilometers.'),
    })
    .optional()
    .describe(
      'Published circle for this revision, usable with earthquake_count_events or earthquake_search_events.',
    ),
  next_update: z
    .string()
    .optional()
    .describe('Next scheduled update, ISO 8601 UTC; absent once updates stop.'),
  windows: z
    .array(
      z
        .object({
          label: z.string().describe('Window label, e.g. "1 Day", "1 Week".'),
          start: z.string().describe('Window start at forecast issue time, ISO 8601 UTC.'),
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
            .describe('Chance of an aftershock at least as large as the mainshock, if published.'),
          bins: z.array(ForecastBinSchema).describe('Magnitude bins in upstream order.'),
        })
        .describe('One forecast window.'),
    )
    .describe('Forecast windows in upstream order.'),
});

const forecastVersionUpdated = z
  .string()
  .optional()
  .describe('Catalog update time, ISO 8601 UTC, if known.');

/** Full forecast revisions and individual download failures, oldest timestamp first. */
export const AftershockForecastsSchema = z
  .array(
    z
      .union([
        AftershockForecastSchema.extend({ version_updated: forecastVersionUpdated }).describe(
          'Available forecast revision.',
        ),
        z
          .object({
            version_updated: forecastVersionUpdated,
            reason: z
              .literal('fetch_failed')
              .describe('Forecast missing, unreadable, or unfinished at the deadline.'),
          })
          .describe('Cataloged revision whose forecast is unavailable.'),
      ])
      .describe('Forecast revision or its download failure.'),
  )
  .describe('All non-deleted revisions for forecast_version all, oldest first and undated last.');

/** One PAGER loss estimate: its alert level and every probability bracket. */
const pagerEstimateSchema = (unit: string) =>
  z.object({
    level: z
      .string()
      .optional()
      .describe(
        'Alert for this estimate (green, yellow, orange, red). The event uses the higher alert. Omitted if unpublished.',
      ),
    bins: z
      .array(
        z
          .object({
            min: z.number().describe(`Lower bound, inclusive, in ${unit}.`),
            max: z.number().describe(`Upper bound, exclusive, in ${unit}.`),
            color: z.string().optional().describe('Bracket alert color, if published.'),
            probability: z.number().describe('Probability (0–1) of an outcome in this bracket.'),
          })
          .describe('One probability bracket.'),
      )
      .describe('All brackets in source order.'),
  });

/** USGS PAGER loss estimates and population exposure. */
export const PagerEstimatesSchema = z.object({
  version_updated: z.string().optional().describe('PAGER publication time, ISO 8601 UTC.'),
  alert_level: z
    .string()
    .optional()
    .describe('Overall alert for this PAGER version: green, yellow, orange, or red, if published.'),
  fatality: pagerEstimateSchema('deaths').describe('Estimated shaking-related fatalities.'),
  economic: pagerEstimateSchema('millions of USD').describe('Estimated economic losses.'),
  impact: z
    .array(z.string())
    .optional()
    .describe('PAGER impact statements in source order, if published.'),
  context: z
    .object({
      building_vulnerability: z.string().optional().describe('Regional building vulnerability.'),
      past_earthquake: z
        .string()
        .optional()
        .describe('Historical earthquake and exposure context.'),
      secondary_hazards: z.string().optional().describe('Secondary hazards in past earthquakes.'),
    })
    .optional()
    .describe('PAGER regional background, separate from observed impact for this event.'),
  exposure: z
    .object({
      mmi: z.array(z.number()).describe('Column Modified Mercalli intensities, in source order.'),
      population: z.array(z.number()).describe('Estimated people exposed by intensity, all areas.'),
      countries: z
        .array(
          z
            .object({
              country_code: z
                .string()
                .describe(
                  'PAGER area code. XF: California; EU: Central/Eastern US; WU: Western US; UK: unassigned; GB: United Kingdom.',
                ),
              country_name: z
                .string()
                .optional()
                .describe('PAGER-specific area name for XF, EU, WU, and UK.'),
              population: z
                .array(z.number())
                .describe('Estimated people exposed by intensity in this area.'),
            })
            .describe('One country or region row.'),
        )
        .describe('All areas in source order, including all-zero rows; empty if none listed.'),
    })
    .describe('Estimated population exposed to each shaking intensity.'),
});

/** One published PAGER version summary in the chronological version timeline. */
export const PagerVersionSummarySchema = z
  .object({
    version_updated: z.string().optional().describe('PAGER publication time, ISO 8601 UTC.'),
    alert_level: z
      .string()
      .optional()
      .describe('Version alert: pending, green, yellow, orange, or red, if published.'),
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
    cdi: z.number().describe('Community Decimal Intensity (0–12).'),
    responses: z.number().describe('DYFI felt-report count.'),
    distance_km: z.number().describe('Hypocentral distance, km.'),
    latitude: z.number().describe('Place latitude in decimal degrees.'),
    longitude: z.number().describe('Place longitude in decimal degrees.'),
    std_dev: z.number().optional().describe('CDI standard deviation, if published.'),
    suspect: z
      .literal(true)
      .optional()
      .describe('True if USGS flagged this row; absent otherwise.'),
  })
  .describe('One DYFI intensity row.');

/** Per-place DYFI intensities from `cdi_zip.txt`, sorted by CDI descending. */
export const DyfiPlacesSchema = z.object({
  place_count: z.number().describe('Total places in this table.'),
  response_count: z
    .number()
    .int()
    .nonnegative()
    .describe('Sum of reports across all place rows. This can differ from detail.dyfi.responses.'),
  places: z.array(DyfiPlaceSchema).describe('Every place row, sorted by CDI descending.'),
});

/** Model estimates for every city in PAGER's all_cities list. */
export const CityShakingSchema = z.object({
  version_updated: z
    .string()
    .optional()
    .describe('Preferred PAGER publication time, ISO 8601 UTC.'),
  city_count: z.number().describe('Number of rows, including cities with unknown populations.'),
  cities: z
    .array(
      z
        .object({
          name: z.string().describe('City name as published.'),
          country_code: z.string().optional().describe('Published country code.'),
          latitude: z.number().describe('Latitude in decimal degrees.'),
          longitude: z.number().describe('Longitude in decimal degrees.'),
          population: z
            .number()
            .optional()
            .describe('City population, omitted for unknown counts.'),
          mmi: z.number().describe('Modeled Modified Mercalli intensity at the city.'),
          is_capital: z.boolean().describe('Whether PAGER flags a regional or national capital.'),
        })
        .describe('One PAGER city.'),
    )
    .describe('All cities by decreasing MMI, ties in source order.'),
});

/** Published ShakeAlert product metadata and any available post-event estimates. */
export const ShakeAlertSchema = z.object({
  status: z.string().optional().describe('ShakeAlert product status, such as CONFIRMED or MISSED.'),
  review_status: z.string().optional().describe('Product review status.'),
  version_updated: z.string().optional().describe('Product publication time, ISO 8601 UTC.'),
  announcement: z.string().optional().describe('USGS message announcement and caveats.'),
  phone_alerts: z
    .string()
    .optional()
    .describe('Wireless Emergency Alerts (WEA) distribution report.'),
  initial_alert: z
    .object({
      seconds_after_origin: z.number().describe('Seconds from origin to the first alert.'),
      magnitude: z.number().describe('Magnitude estimated at the first alert.'),
      num_stations: z.number().optional().describe('Stations used at the first alert.'),
    })
    .optional()
    .describe('Initial ShakeAlert estimates before subsequent updates.'),
  cities: z
    .array(
      z
        .object({
          name: z.string().describe('City name.'),
          distance_km: z.number().describe('Reported distance in km.'),
          warning_time_s: z
            .number()
            .describe('Estimated warning time in seconds. Zero means no lead time.'),
          mmi: z.number().describe('Modified Mercalli intensity from the summary.'),
        })
        .describe('One city from the ShakeAlert summary.'),
    )
    .optional()
    .describe('USGS-selected cities in source order.'),
});

/** A requested include group the response does not carry. */
export const UnavailableIncludeSchema = z
  .object({
    group: z.enum(EVENT_INCLUDE_GROUPS).describe('The requested group.'),
    reason: z
      .enum(['not_published', 'fetch_failed', 'not_read_from_source'])
      .describe(
        'not_published means required data is unpublished. fetch_failed means retrieval or parsing failed. not_read_from_source means this server does not read the group from this catalog.',
      ),
  })
  .describe('One requested group that was not returned.');

type EventOrigin = z.infer<typeof EventOriginSchema>;
type EventMagnitude = z.infer<typeof EventMagnitudeSchema>;
type EventMomentTensor = z.infer<typeof EventMomentTensorSchema>;
type EventArrival = z.infer<typeof EventArrivalSchema>;
type AftershockForecastOutput = z.infer<typeof AftershockForecastSchema>;
type AftershockForecastRevisionOutput = z.infer<typeof AftershockForecastsSchema>[number];
type PagerEstimatesOutput = z.infer<typeof PagerEstimatesSchema>;
type PagerVersionSummaryOutput = z.infer<typeof PagerVersionSummarySchema>;
type DyfiPlacesOutput = z.infer<typeof DyfiPlacesSchema>;
type UnavailableInclude = z.infer<typeof UnavailableIncludeSchema>;

/** The include groups of an event lookup, as `format()` receives them. */
interface EventIncludesOutput {
  aftershock_forecast?: AftershockForecastOutput | undefined;
  aftershock_forecasts?: AftershockForecastRevisionOutput[] | undefined;
  arrivals?: EventArrival[] | undefined;
  city_shaking?: z.infer<typeof CityShakingSchema> | undefined;
  dyfi_places?: DyfiPlacesOutput | undefined;
  magnitudes?: EventMagnitude[] | undefined;
  moment_tensors?: EventMomentTensor[] | undefined;
  origins?: EventOrigin[] | undefined;
  pager?: PagerEstimatesOutput | undefined;
  pager_versions?: PagerVersionSummaryOutput[] | undefined;
  shake_alert?: z.infer<typeof ShakeAlertSchema> | undefined;
  summary?: EventTextOutput[] | undefined;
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
    ['Magnitude error', origin.magnitude_error],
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

function formatMomentTensor(tensor: EventMomentTensor): string {
  const tags = [
    tensor.source === undefined ? undefined : `source ${literalText(tensor.source)}`,
    tensor.solution_source === undefined
      ? undefined
      : `solution source ${literalText(tensor.solution_source)}`,
    tensor.code === undefined ? undefined : `code ${literalText(tensor.code)}`,
    tensor.is_preferred ? 'preferred' : undefined,
  ].filter((tag) => tag != null);
  const head = `- **${literalText(tensor.magnitude_type ?? 'moment tensor')}**${tags.length > 0 ? ` (${tags.join(', ')})` : ''}`;
  const body = [
    segments([
      ['Magnitude', tensor.magnitude],
      ['Derived depth', tensor.derived_depth_km, ' km'],
      ['Scalar moment', tensor.scalar_moment_nm, ' N·m'],
      ['Double-couple', tensor.percent_double_couple],
    ]),
    ...formatNodalPlanes([tensor.nodal_plane_1, tensor.nodal_plane_2]),
    segments([
      ['Review status', tensor.review_status],
      ['Updated', tensor.version_updated],
    ]),
  ]
    .filter((part) => part.length > 0)
    .join(' | ');
  return body ? `${head}: ${body}` : head;
}

function formatMagnitude(magnitude: EventMagnitude): string {
  const name = [magnitude.type, magnitude.value]
    .filter((part) => part !== undefined)
    .map(literalText)
    .join(' ');
  const head = `- **${name || 'magnitude'}**${magnitude.is_preferred ? ' (preferred)' : ''}`;
  const body = segments([
    ['Uncertainty', magnitude.uncertainty],
    ['Confidence level', magnitude.confidence_level, '%'],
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
  not_read_from_source: 'this server does not read this group from the event’s catalog',
};

function formatAftershockForecast(forecast: AftershockForecastOutput): string[] {
  const lines = [
    segments([
      ['Advisory window', forecast.advisory_window],
      ['Created', forecast.created],
      ['Expires', forecast.expires],
      ['Next update', forecast.next_update],
    ]),
  ];
  if (forecast.model !== undefined) {
    lines.push(
      ...(needsJson(forecast.model)
        ? jsonBlock({ model: forecast.model })
        : [`Model: ${literalText(forecast.model)}`]),
    );
  }
  if (forecast.region) {
    const { latitude, longitude, radius_km } = forecast.region;
    lines.push(`Region: ${latitude}°, ${longitude}° | Radius: ${radius_km} km`);
  }
  if (forecast.observed !== undefined) {
    lines.push('', '**Observed aftershocks**', '');
    if (forecast.observed.length === 0) lines.push('_The forecast lists no observation rows._');
    else {
      lines.push(
        '| Magnitude ≥ | Count |',
        '|---|---|',
        ...forecast.observed.map(({ magnitude, count }) => `| ${magnitude} | ${count} |`),
      );
    }
  }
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
  return lines;
}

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

  if (result.moment_tensors) {
    lines.push(
      '',
      `### Moment tensors (${result.moment_tensors.length}, preferred first)`,
      ...result.moment_tensors.map(formatMomentTensor),
    );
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
    lines.push('', '### Aftershock forecast (USGS OAF)', ...formatAftershockForecast(forecast));
  }

  const forecastHistory = result.aftershock_forecasts;
  if (forecastHistory) {
    lines.push(
      '',
      `### Aftershock forecast history (${forecastHistory.length}, oldest timestamp first)`,
    );
    for (const revision of forecastHistory) {
      lines.push(
        '',
        `**Version updated:** ${revision.version_updated ?? 'unknown'}`,
        ...('reason' in revision
          ? [`Reason: ${revision.reason}`]
          : formatAftershockForecast(revision)),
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
      if (pager.context) {
        lines.push('', '**PAGER regional context**', '');
        const { building_vulnerability, past_earthquake, secondary_hazards } = pager.context;
        if (building_vulnerability)
          lines.push(`- Building vulnerability: ${literalFilterText(building_vulnerability)}`);
        if (past_earthquake) lines.push(`- Past earthquake: ${literalFilterText(past_earthquake)}`);
        if (secondary_hazards)
          lines.push(`- Secondary hazards: ${literalFilterText(secondary_hazards)}`);
      }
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
    lines.push(
      '',
      `### DYFI intensities by place (places: ${dyfiPlaces.place_count}, reports: ${dyfiPlaces.response_count}, highest CDI first)`,
    );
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

  if (result.summary) {
    lines.push(
      '',
      `### USGS summary (${result.summary.length})`,
      ...formatTexts('Summary', result.summary),
    );
  }

  const shaking = result.city_shaking;
  if (shaking) {
    lines.push('', `### PAGER modeled shaking by city (${shaking.city_count}, highest MMI first)`);
    if (shaking.version_updated)
      lines.push(`PAGER updated: ${literalText(shaking.version_updated)}`);
    if (shaking.cities.length === 0) lines.push('_PAGER lists no cities._');
    else if (shaking.cities.some((row) => needsJson(row.name) || needsJson(row.country_code))) {
      lines.push(...jsonBlock(shaking.cities));
    } else {
      lines.push(
        '',
        '| City | Country code | MMI | Latitude | Longitude | Population | Capital |',
        '|---|---|---|---|---|---|---|',
      );
      for (const row of shaking.cities) {
        lines.push(
          `| ${[literalFilterText(row.name), row.country_code === undefined ? '' : literalFilterText(row.country_code), row.mmi, row.latitude, row.longitude, row.population, row.is_capital].join(' | ')} |`,
        );
      }
    }
  }

  const alert = result.shake_alert;
  if (alert) {
    lines.push('', '### ShakeAlert post-event summary');
    const meta = segments([
      ['Status', alert.status],
      ['Review status', alert.review_status],
      ['Updated', alert.version_updated],
    ]);
    if (meta) lines.push(meta);
    if (alert.announcement)
      lines.push('', `Announcement: ${literalFilterText(alert.announcement)}`);
    if (alert.phone_alerts)
      lines.push('', `Wireless Emergency Alerts (WEA): ${literalFilterText(alert.phone_alerts)}`);
    if (alert.initial_alert) {
      lines.push(
        '',
        segments([
          ['Initial alert', alert.initial_alert.seconds_after_origin, ' s after origin'],
          ['Magnitude', alert.initial_alert.magnitude],
          ['Stations', alert.initial_alert.num_stations],
        ]),
      );
    }
    if (alert.cities) {
      lines.push('', 'USGS estimates for selected cities. Individual delivery times are unknown.');
      if (alert.cities.length === 0) lines.push('_No cities listed._');
      else if (alert.cities.some((row) => needsJson(row.name)))
        lines.push(...jsonBlock(alert.cities));
      else {
        lines.push(
          '',
          '| City | Distance (km) | Estimated warning (s) | MMI |',
          '|---|---|---|---|',
        );
        for (const row of alert.cities) {
          lines.push(
            `| ${literalFilterText(row.name)} | ${row.distance_km} | ${row.warning_time_s} | ${row.mmi} |`,
          );
        }
      }
    }
  }

  if (result.unavailable_includes) {
    lines.push(
      '',
      '### Unavailable includes',
      ...result.unavailable_includes.map(({ group, reason }) => {
        // A failed EMSC catalog query cannot establish whether it has a solution.
        const explanation =
          group === 'moment_tensors' && reason === 'fetch_failed'
            ? 'the tensor lookup failed, so availability is unknown'
            : UNAVAILABLE_TEXT[reason];
        return `- ${group}: ${reason} — ${explanation}`;
      }),
    );
  }

  return lines;
}

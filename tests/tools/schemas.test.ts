/**
 * @fileoverview Tests for shared earthquake event schema and formatEvent helper.
 * @module tests/tools/schemas.test
 */

import { describe, expect, it } from 'vitest';
import type { EarthquakeDetailOutput, EarthquakeEventOutput } from '@/mcp-server/tools/schemas.js';
import {
  DyfiPlacesSchema,
  EarthquakeDetailSchema,
  EarthquakeEventSchema,
  EventMomentTensorSchema,
  EventTextSchema,
  formatEvent,
  formatEventDetail,
  formatEventIncludes,
  PagerEstimatesSchema,
  PagerVersionsSchema,
} from '@/mcp-server/tools/schemas.js';

const fullEvent: EarthquakeEventOutput = {
  id: 'us6000sznj',
  title: 'M 7.1 - 15 km ESE of Ridgecrest, CA',
  magnitude: 7.1,
  magnitude_type: 'mw',
  time: '2019-07-06T03:19:53.040Z',
  updated: '2019-07-08T18:00:00.000Z',
  place: '15 km ESE of Ridgecrest, CA',
  latitude: 35.7695,
  longitude: -117.5993,
  depth_km: 8,
  felt: 18000,
  cdi: 7.1,
  mmi: 8.3,
  alert: 'orange',
  tsunami: 0,
  significance: 1539,
  status: 'reviewed',
  event_url: 'https://earthquake.usgs.gov/earthquakes/eventpage/us6000sznj',
  detail_url: 'https://earthquake.usgs.gov/fdsnws/event/1/query?eventid=us6000sznj&format=geojson',
};

const sparseEvent: EarthquakeEventOutput = {
  id: 'nc12345678',
  title: 'M 1.2 - Northern California',
  magnitude: 1.2,
  magnitude_type: 'ml',
  time: '2026-01-01T00:00:00.000Z',
  updated: '2026-01-01T00:05:00.000Z',
  place: 'Northern California',
  latitude: 38.8,
  longitude: -122.8,
  depth_km: null,
  felt: null,
  cdi: null,
  mmi: null,
  alert: null,
  tsunami: 0,
  significance: null,
  status: 'automatic',
};

describe('EarthquakeEventSchema', () => {
  it('parses a complete event with all optional fields', () => {
    const result = EarthquakeEventSchema.safeParse(fullEvent);
    expect(result.success).toBe(true);
  });

  it('parses a sparse event with null optional fields', () => {
    const result = EarthquakeEventSchema.safeParse(sparseEvent);
    expect(result.success).toBe(true);
  });

  it('rejects an event with an invalid alert value', () => {
    const result = EarthquakeEventSchema.safeParse({ ...fullEvent, alert: 'purple' });
    expect(result.success).toBe(false);
  });

  it('rejects an event with an invalid status value', () => {
    const result = EarthquakeEventSchema.safeParse({ ...fullEvent, status: 'pending' });
    expect(result.success).toBe(false);
  });

  it('accepts all valid alert levels', () => {
    for (const alert of ['green', 'yellow', 'orange', 'red'] as const) {
      const result = EarthquakeEventSchema.safeParse({ ...fullEvent, alert });
      expect(result.success).toBe(true);
    }
  });

  it('accepts null alert (no PAGER data)', () => {
    const result = EarthquakeEventSchema.safeParse({ ...fullEvent, alert: null });
    expect(result.success).toBe(true);
  });

  it('accepts all valid status values', () => {
    for (const status of ['automatic', 'reviewed', 'deleted'] as const) {
      const result = EarthquakeEventSchema.safeParse({ ...fullEvent, status });
      expect(result.success).toBe(true);
    }
  });

  it('accepts null status for a source that publishes no review state', () => {
    const result = EarthquakeEventSchema.safeParse({ ...fullEvent, status: null });
    expect(result.success).toBe(true);
  });

  it('accepts null tsunami for a source that publishes no tsunami flag', () => {
    const result = EarthquakeEventSchema.safeParse({ ...fullEvent, tsunami: null });
    expect(result.success).toBe(true);
  });

  it('accepts source_catalog and auth when the source reports them', () => {
    const result = EarthquakeEventSchema.safeParse({
      ...fullEvent,
      source_catalog: 'EMSC-RTS',
      auth: 'NEIC',
    });
    expect(result.success).toBe(true);
  });

  it('accepts an event with source_catalog and auth omitted', () => {
    const result = EarthquakeEventSchema.safeParse(fullEvent);
    expect(result.success).toBe(true);
    expect(result.data?.source_catalog).toBeUndefined();
    expect(result.data?.auth).toBeUndefined();
  });

  it('accepts null depth_km for historical events', () => {
    const result = EarthquakeEventSchema.safeParse({ ...fullEvent, depth_km: null });
    expect(result.success).toBe(true);
  });

  it('rejects event missing required id field', () => {
    const { id: _id, ...withoutId } = fullEvent;
    const result = EarthquakeEventSchema.safeParse(withoutId);
    expect(result.success).toBe(false);
  });

  it('rejects event missing required magnitude field', () => {
    const { magnitude: _mag, ...withoutMag } = fullEvent;
    const result = EarthquakeEventSchema.safeParse(withoutMag);
    expect(result.success).toBe(false);
  });

  it('accepts event_url and detail_url as optional — omitting both is valid', () => {
    const { event_url: _eu, detail_url: _du, ...withoutUrls } = fullEvent;
    const result = EarthquakeEventSchema.safeParse(withoutUrls);
    expect(result.success).toBe(true);
  });
});

describe('formatEvent', () => {
  it('includes all key fields for a full event', () => {
    const lines = formatEvent(fullEvent);
    const text = lines.join('\n');
    expect(text).toContain(fullEvent.id);
    expect(text).toContain(String(fullEvent.magnitude));
    expect(text).toContain(fullEvent.magnitude_type);
    expect(text).toContain(fullEvent.place);
    expect(text).toContain(fullEvent.time);
    expect(text).toContain(fullEvent.updated);
    expect(text).toContain(fullEvent.status);
  });

  it('renders depth when present', () => {
    const lines = formatEvent(fullEvent);
    const text = lines.join('\n');
    expect(text).toContain('8 km');
  });

  it('renders "unknown" depth when depth_km is null', () => {
    const lines = formatEvent(sparseEvent);
    const text = lines.join('\n');
    expect(text).toContain('unknown');
  });

  it('renders PAGER alert level in uppercase for a real alert', () => {
    const lines = formatEvent(fullEvent);
    const text = lines.join('\n');
    expect(text).toContain('ORANGE');
  });

  it('renders "Not computed" when alert is null', () => {
    const lines = formatEvent(sparseEvent);
    const text = lines.join('\n');
    expect(text).toContain('Not computed');
  });

  it('renders all four alert levels correctly', () => {
    for (const alert of ['green', 'yellow', 'orange', 'red'] as const) {
      const event = { ...fullEvent, alert };
      const text = formatEvent(event).join('\n');
      expect(text).toContain(alert.toUpperCase());
    }
  });

  it('renders tsunami flag as 0 when no warning', () => {
    const lines = formatEvent(fullEvent);
    const text = lines.join('\n');
    // tsunami value 0 must appear in output
    expect(text).toMatch(/Tsunami.*0/);
  });

  it('renders tsunami flag 1 as an oceanic-event flag, not as a warning', () => {
    const event = { ...fullEvent, tsunami: 1 };
    const text = formatEvent(event).join('\n');
    expect(text).toContain('Large oceanic event');
    expect(text).toContain('tsunami.gov');
    expect(text).not.toContain('Warning issued');
  });

  it('renders felt count in Impact section when present', () => {
    const lines = formatEvent(fullEvent);
    const text = lines.join('\n');
    expect(text).toContain('18000');
    expect(text).toContain('DYFI');
  });

  it('renders MMI in Impact section when present', () => {
    const lines = formatEvent(fullEvent);
    const text = lines.join('\n');
    expect(text).toContain('ShakeMap MMI on land: 8.3');
  });

  it('renders CDI in Impact section when present', () => {
    const lines = formatEvent(fullEvent);
    const text = lines.join('\n');
    expect(text).toContain('CDI');
    expect(text).toContain('7.1');
  });

  it('renders significance in Impact section when present', () => {
    const lines = formatEvent(fullEvent);
    const text = lines.join('\n');
    expect(text).toContain('Significance');
    expect(text).toContain('1539');
  });

  it('renders the Impact line as a single not-reported list when every impact field is null', () => {
    const lines = formatEvent(sparseEvent);
    const impactLines = lines.filter((l) => l.startsWith('**Impact:**'));
    expect(impactLines).toEqual([
      '**Impact:** Not reported: DYFI felt reports, ShakeMap MMI on land, CDI, significance',
    ]);
  });

  it('renders USGS page URL when present', () => {
    const lines = formatEvent(fullEvent);
    const text = lines.join('\n');
    expect(text).toContain('USGS page:');
    expect(text).toContain(fullEvent.event_url!);
  });

  it('omits USGS page line when event_url is absent', () => {
    const lines = formatEvent(sparseEvent);
    const text = lines.join('\n');
    expect(text).not.toContain('USGS page:');
  });

  it('renders detail URL when present', () => {
    const lines = formatEvent(fullEvent);
    const text = lines.join('\n');
    expect(text).toContain('Detail URL:');
    expect(text).toContain(fullEvent.detail_url!);
  });

  it('omits detail URL line when detail_url is absent', () => {
    const lines = formatEvent(sparseEvent);
    const text = lines.join('\n');
    expect(text).not.toContain('Detail URL:');
  });

  it('renders associated IDs in upstream order directly under the ID line (issue #53)', () => {
    const event = EarthquakeEventSchema.parse({
      ...fullEvent,
      id: 'us6000qw60',
      associated_ids: ['at00t06p1k', 'pt25210002', 'usauto6000qw60'],
    });
    const lines = formatEvent(event);
    expect(lines[1]).toMatch(/^\*\*ID:\*\* us6000qw60 \|/);
    expect(lines[2]).toBe('**Associated IDs:** at00t06p1k, pt25210002, usauto6000qw60');
  });

  it('renders no associated-IDs line when the field is absent', () => {
    expect(formatEvent(fullEvent).join('\n')).not.toContain('Associated IDs');
  });

  it.each([
    [35.7695, -117.5993, '**Location:** 35.7695°, -117.5993°'],
    [35.04, -117.5993333, '**Location:** 35.04°, -117.5993333°'],
    [0, 0, '**Location:** 0°, 0°'],
  ])('renders the published coordinate values %s and %s', (latitude, longitude, line) => {
    const event = EarthquakeEventSchema.parse({ ...fullEvent, latitude, longitude });
    expect(event.latitude).toBe(latitude);
    expect(event.longitude).toBe(longitude);
    expect(formatEvent(event)).toContain(line);
  });

  it('returns an array of strings (not a single string)', () => {
    const lines = formatEvent(fullEvent);
    expect(Array.isArray(lines)).toBe(true);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(typeof line).toBe('string');
    }
  });

  it('does not fabricate impact data for an EMSC-style event with all nulls', () => {
    const emscStyleEvent: EarthquakeEventOutput = {
      ...sparseEvent,
      felt: null,
      cdi: null,
      mmi: null,
      significance: null,
      alert: null,
      tsunami: null,
      status: null,
    };
    const text = formatEvent(emscStyleEvent).join('\n');
    // Absence is stated, never rendered as a value
    expect(text).not.toMatch(/ShakeMap MMI on land: /);
    expect(text).not.toMatch(/CDI: /);
    expect(text).not.toMatch(/Significance: /);
    expect(text).not.toMatch(/DYFI reports: /);
    expect(text).toContain('**Impact:** Not reported:');
  });
});

describe('formatEvent — null impact fields reach content[] (issue #17)', () => {
  it.each([
    ['felt', 'DYFI felt reports'],
    ['mmi', 'ShakeMap MMI on land'],
    ['cdi', 'CDI'],
    ['significance', 'significance'],
  ] as const)('names %s in the not-reported list when it is null', (field, label) => {
    const text = formatEvent({ ...fullEvent, [field]: null }).join('\n');
    expect(text).toContain(`Not reported: ${label}`);
  });

  it('keeps reported impact values alongside the not-reported list', () => {
    const text = formatEvent({ ...fullEvent, cdi: null, mmi: null }).join('\n');
    expect(text).toContain('DYFI reports: 18000');
    expect(text).toContain('Significance: 1539');
    expect(text).toContain('Not reported: ShakeMap MMI on land, CDI');
  });

  it('distinguishes zero DYFI reports from an unreported count', () => {
    const text = formatEvent({ ...fullEvent, felt: 0 }).join('\n');
    expect(text).toContain('DYFI reports: 0');
    expect(text).not.toContain('Not reported:');
  });

  it('renders an explicit not-published state for a null status', () => {
    const text = formatEvent({ ...fullEvent, status: null }).join('\n');
    expect(text).toContain('**Provenance:** Status: not published by source');
  });

  it('renders an explicit not-published state for a null tsunami flag', () => {
    const text = formatEvent({ ...fullEvent, tsunami: null }).join('\n');
    expect(text).toContain('**Tsunami flag:** not published by source');
  });

  it('renders source_catalog and auth when the source publishes them', () => {
    const text = formatEvent({
      ...fullEvent,
      status: null,
      source_catalog: 'EMSC-RTS',
      auth: 'NEIC',
    }).join('\n');
    expect(text).toContain('Catalog: EMSC-RTS');
    expect(text).toContain('Agency: NEIC');
  });

  it('renders every schema field an EMSC event carries, so content[] matches structuredContent', () => {
    const emscEvent: EarthquakeEventOutput = {
      ...sparseEvent,
      status: null,
      tsunami: null,
      source_catalog: 'EMSC-RTS',
      auth: 'NDI',
      emsc_felt_reports: 0,
      // Decoded at the EMSC service boundary (issue #35) — a raw "se" code never
      // reaches this schema; its two axes arrive as two fields.
      event_type: 'earthquake',
      event_certainty: 'suspected',
    };

    /** Rendered fragment that proves each structuredContent field reached content[]. */
    const expectedFragments: Record<string, string> = {
      id: emscEvent.id,
      title: emscEvent.title,
      magnitude: '**Magnitude:** 1.2',
      magnitude_type: '(ml)',
      time: emscEvent.time,
      updated: emscEvent.updated,
      place: emscEvent.place,
      latitude: '38.8',
      longitude: '-122.8',
      depth_km: '**Depth:** unknown',
      emsc_felt_reports: 'EMSC-CSEM felt reports: 0',
      felt: 'DYFI felt reports',
      cdi: 'CDI',
      mmi: 'ShakeMap MMI on land',
      alert: '**PAGER Alert:** Not computed',
      tsunami: '**Tsunami flag:** not published by source',
      significance: 'significance',
      status: '**Provenance:** Status: not published by source',
      source_catalog: 'Catalog: EMSC-RTS',
      auth: 'Agency: NDI',
      event_type: '**Event type:** earthquake',
      event_certainty: '(certainty: suspected)',
    };

    // Absent from this event, so absent from both surfaces — that is parity too
    const absent = [
      'event_url',
      'detail_url',
      'associated_ids',
      'azimuthal_gap_deg',
      'num_stations_used',
      'minimum_distance_deg',
      'standard_error_s',
      'product_types',
    ];
    expect(Object.keys(EarthquakeEventSchema.shape).sort()).toEqual(
      [...Object.keys(expectedFragments), ...absent].sort(),
    );

    const text = formatEvent(emscEvent).join('\n');
    for (const [field, fragment] of Object.entries(expectedFragments)) {
      expect(text, `field "${field}" missing from content[]`).toContain(fragment);
    }
  });
});

describe('EarthquakeEventSchema — null magnitude (issue #13)', () => {
  it('accepts magnitude: null for events where no magnitude was computed', () => {
    const parsed = EarthquakeEventSchema.parse({
      ...sparseEvent,
      title: 'M ? - 234 km SE of Attu Station, Alaska',
      magnitude: null,
      magnitude_type: 'unknown',
    });
    expect(parsed.magnitude).toBeNull();
  });

  it('still accepts a real magnitude 0 (M0 microquakes exist)', () => {
    const parsed = EarthquakeEventSchema.parse({ ...sparseEvent, magnitude: 0 });
    expect(parsed.magnitude).toBe(0);
  });

  it('formatEvent renders null magnitude as "unknown", not 0', () => {
    const lines = formatEvent({
      ...sparseEvent,
      title: 'M ? - 234 km SE of Attu Station, Alaska',
      magnitude: null,
      magnitude_type: 'unknown',
    });
    const text = lines.join('\n');
    expect(text).toContain('**Magnitude:** unknown (unknown)');
    expect(text).not.toContain('**Magnitude:** 0');
  });

  it('formatEvent renders magnitude 0 as the number 0', () => {
    const lines = formatEvent({ ...sparseEvent, magnitude: 0 });
    expect(lines.join('\n')).toContain('**Magnitude:** 0 (ml)');
  });
});

describe('EarthquakeEventSchema — event_type (issue #24)', () => {
  it('accepts an event with no event_type — not every source publishes one', () => {
    const result = EarthquakeEventSchema.safeParse(sparseEvent);
    expect(result.success).toBe(true);
    expect(result.data?.event_type).toBeUndefined();
  });

  it.each(['quarry blast', 'explosion', 'ice quake', 'ue'])(
    'renders %s so a non-tectonic record cannot read as seismicity',
    (eventType) => {
      const text = formatEvent({ ...fullEvent, event_type: eventType }).join('\n');
      expect(text).toContain(`**Event type:** ${eventType}`);
    },
  );

  it('renders an ordinary earthquake when the source publishes its classification', () => {
    const text = formatEvent({ ...fullEvent, event_type: 'earthquake' }).join('\n');
    expect(text).toContain('**Event type:** earthquake');
    expect(text).not.toContain('certainty:');
  });

  it('omits the line entirely when the source published no classification', () => {
    const text = formatEvent(sparseEvent).join('\n');
    expect(text).not.toContain('**Event type:**');
  });
});

describe('EarthquakeEventSchema — event_certainty (issue #35)', () => {
  it('renders both classification fields of an ordinary EMSC earthquake', () => {
    const event = EarthquakeEventSchema.parse({
      ...fullEvent,
      source_catalog: 'EMSC-RTS',
      title: 'M 7.1 - SOUTHERN CALIFORNIA',
      event_type: 'earthquake',
      event_certainty: 'known',
    });
    expect(event).toMatchObject({ event_type: 'earthquake', event_certainty: 'known' });
    expect(formatEvent(event)).toContain('**Event type:** earthquake (certainty: known)');
  });

  it.each(['suspected', 'unknown', 'unreported'] as const)(
    'renders a %s earthquake with its published certainty',
    (certainty) => {
      const text = formatEvent({
        ...fullEvent,
        event_type: 'earthquake',
        event_certainty: certainty,
      }).join('\n');
      expect(text).toContain(`**Event type:** earthquake (certainty: ${certainty})`);
    },
  );

  it('carries the certainty onto an unusual type, so suspected never reads as confirmed', () => {
    const suspected = formatEvent({
      ...fullEvent,
      event_type: 'explosion',
      event_certainty: 'suspected',
    }).join('\n');
    const known = formatEvent({
      ...fullEvent,
      event_type: 'explosion',
      event_certainty: 'known',
    }).join('\n');
    expect(suspected).toContain('**Event type:** explosion (certainty: suspected)');
    expect(known).toContain('**Event type:** explosion (certainty: known)');
    expect(suspected).not.toBe(known);
  });

  it('renders a USGS classification unchanged — that source publishes no certainty', () => {
    const text = formatEvent({ ...fullEvent, event_type: 'quarry blast' }).join('\n');
    expect(text).toContain('**Event type:** quarry blast');
    expect(text).not.toContain('certainty:');
  });

  it('does not assume a classification when EMSC publishes only certainty', () => {
    const text = formatEvent({
      ...sparseEvent,
      source_catalog: 'EMSC-RTS',
      event_certainty: 'suspected',
    }).join('\n');
    expect(text).toContain('suspected');
    expect(text).not.toMatch(/\*\*Event type:\*\* earthquake/);
  });

  it('accepts an event with no certainty and rejects a value outside the axis', () => {
    expect(EarthquakeEventSchema.safeParse(sparseEvent).success).toBe(true);
    expect(
      EarthquakeEventSchema.safeParse({ ...sparseEvent, event_certainty: 'probably' }).success,
    ).toBe(false);
  });
});

describe('formatEventDetail (issue #25)', () => {
  it('distinguishes nodal provenance source from code', () => {
    const source = formatEventDetail({
      moment_tensor: { nodal_planes_from: { product: 'moment-tensor', source: 'ab' } },
    }).join('\n');
    const code = formatEventDetail({
      moment_tensor: { nodal_planes_from: { product: 'moment-tensor', code: 'ab' } },
    }).join('\n');
    expect(source).toContain('Nodal planes from: moment-tensor / source: ab');
    expect(code).toContain('Nodal planes from: moment-tensor / code: ab');
    expect(source).not.toBe(code);
  });

  const fullDetail: EarthquakeDetailOutput = {
    losspager: {
      alert_level: 'red',
      report_url: 'https://earthquake.usgs.gov/product/losspager/us6000m0xl/us/1/onepager.pdf',
    },
    shakemap: {
      max_mmi: 8.793,
      max_pga: 1.669,
      max_pgv: 120.336,
      intensity_map_url:
        'https://earthquake.usgs.gov/product/shakemap/us6000m0xl/us/1/download/intensity.jpg',
    },
    dyfi: {
      responses: 420,
      max_cdi: 8.9,
      map_url: 'https://earthquake.usgs.gov/product/dyfi/us6000m0xl/us/1/us6000m0xl_ciim.jpg',
    },
    moment_tensor: {
      scalar_moment_nm: 2.27e20,
      derived_depth_km: 15.5,
      nodal_plane_1: { strike: 49.23, dip: 41.32, rake: 102.5 },
      nodal_plane_2: { strike: 212.78, dip: 49.86, rake: 79.22 },
    },
    ground_failure: { landslide_alert: 'orange', liquefaction_alert: 'red' },
    origin: {
      azimuthal_gap_deg: 36,
      num_stations_used: 282,
      horizontal_error_km: 4.03,
      depth_error_km: 1.807,
      review_status: 'reviewed',
    },
    finite_fault: {
      plane_length_km: 175,
      plane_width_km: 45,
      model_url: 'https://earthquake.usgs.gov/product/finite-fault/us6000m0xl/us/1/FFM.geojson',
    },
  };

  it('renders every leaf of the detail schema, so content[] matches structuredContent', () => {
    const text = formatEventDetail(fullDetail).join('\n');
    for (const fragment of [
      'red',
      'onepager.pdf',
      '8.793',
      '1.669',
      '120.336',
      'download/intensity.jpg',
      '420',
      '8.9',
      '_ciim.jpg',
      String(2.27e20),
      '15.5',
      'strike 49.23°, dip 41.32°, rake 102.5°',
      'strike 212.78°, dip 49.86°, rake 79.22°',
      'orange',
      '36',
      '282',
      '4.03',
      '1.807',
      'reviewed',
      '175',
      '45',
      'FFM.geojson',
    ]) {
      expect(text, `missing "${fragment}" from the rendered detail`).toContain(fragment);
    }
  });

  it('reports absent projected fields without implying zero impact', () => {
    const text = formatEventDetail(undefined).join('\n');
    expect(text).toBe(
      '\n### Analysis products\n_No projected analysis fields are available for this event; this does not imply zero impact._',
    );
    expect(text).not.toContain('**PAGER:**');
    expect(text).not.toContain('**ShakeMap:**');
  });

  it('treats an empty projection the same as an absent one', () => {
    expect(formatEventDetail({}).join('\n')).toBe(
      '\n### Analysis products\n_No projected analysis fields are available for this event; this does not imply zero impact._',
    );
  });

  it('renders only the groups the event carries', () => {
    const text = formatEventDetail({ origin: { azimuthal_gap_deg: 178 } }).join('\n');
    expect(text).toContain('**Origin quality:** Azimuthal gap: 178°');
    expect(text).not.toContain('**PAGER:**');
    expect(text).not.toContain('**Finite fault:**');
  });

  it('names a missing field inside a present group instead of implying zero', () => {
    const text = formatEventDetail({ dyfi: { responses: 12 } }).join('\n');
    expect(text).toContain('Responses: 12');
    expect(text).toContain('Max CDI: not published');
  });

  it('drops a nodal plane clause when the solution carries none', () => {
    const text = formatEventDetail({ moment_tensor: { scalar_moment_nm: 1.5e18 } }).join('\n');
    expect(text).toContain(`Scalar moment: ${1.5e18} N·m`);
    expect(text).toContain('Derived depth: not published');
    expect(text).not.toContain('Nodal plane');
  });

  it('parses as a valid EarthquakeDetailSchema value', () => {
    expect(EarthquakeDetailSchema.safeParse(fullDetail).success).toBe(true);
  });
});

describe('USGS event field descriptions', () => {
  const detail = EarthquakeDetailSchema.shape;

  it('explains both double-couple units without assigning units by network', () => {
    for (const tensor of [detail.moment_tensor.unwrap(), EventMomentTensorSchema]) {
      const description = tensor.shape.percent_double_couple.description;
      expect(description).toContain('0–1 fraction');
      expect(description).toMatch(/above 1.*percent/);
      expect(description).not.toContain('NN');
    }
  });

  it('distinguishes numbered lists from bullets in every text product', () => {
    for (const product of [
      detail.notices.unwrap().element,
      detail.observed_impact.unwrap(),
      detail.observed_impact.unwrap().shape.other_statements.unwrap().element,
      EventTextSchema,
    ]) {
      expect(product.shape.text.description).toContain('"- "');
      expect(product.shape.text.description).toContain('"1. "');
    }
  });
});

describe('EarthquakeDetailSchema & formatEventDetail — finite-fault models (issue #108)', () => {
  const faultShape = EarthquakeDetailSchema.shape.finite_fault.unwrap().shape;
  const modelShape = () => faultShape.other_models.unwrap().element.shape;
  const segmentShape = () => faultShape.segments.unwrap().element.shape;
  const modelUrl = (code: string) =>
    `https://earthquake.usgs.gov/product/finite-fault/${code}/us/1/FFM.geojson`;
  /** The finite-fault lines of the rendered detail. */
  const faultLines = (finite_fault: EarthquakeDetailOutput['finite_fault']) =>
    formatEventDetail({ finite_fault }).filter((line) =>
      /^\*\*(Finite fault|Other finite-fault model):\*\*/.test(line),
    );

  /** us6000slss: two models, one segment each. */
  const slss: NonNullable<EarthquakeDetailOutput['finite_fault']> = {
    plane_length_km: 103.125,
    plane_width_km: 108.2433,
    segments: [{ strike: 199.6996, dip: 58.609, length_km: 57.1476, width_km: 49.0934 }],
    model_url: modelUrl('us6000slss_1'),
    version_updated: '2026-04-02T02:10:32.508Z',
    other_models: [
      {
        code: 'us6000slss_2',
        plane_length_km: 103.125,
        plane_width_km: 113.4375,
        segments: [{ strike: 11.5427, dip: 31.6506, length_km: 43.144, width_km: 62.7218 }],
        model_url: modelUrl('us6000slss_2'),
        version_updated: '2026-04-02T02:08:59.998Z',
      },
    ],
  };

  it('renders the model plane, every segment, and every other model on content[]', () => {
    expect(faultLines(slss)).toEqual([
      `**Finite fault:** Model plane (segment 1): length 103.125 km, width 108.2433 km | Segment 1: strike 199.6996°, dip 58.609°, length 57.1476 km, width 49.0934 km | Updated: 2026-04-02T02:10:32.508Z | Model: [${modelUrl('us6000slss_1')}](<${modelUrl('us6000slss_1')}>)`,
      `**Other finite-fault model:** Code: us6000slss_2 | Model plane (segment 1): length 103.125 km, width 113.4375 km | Segment 1: strike 11.5427°, dip 31.6506°, length 43.144 km, width 62.7218 km | Updated: 2026-04-02T02:08:59.998Z | Model: [${modelUrl('us6000slss_2')}](<${modelUrl('us6000slss_2')}>)`,
    ]);
  });

  it('renders several segments in USGS order (us6000t7zp)', () => {
    expect(
      faultLines({
        plane_length_km: 60,
        plane_width_km: 44,
        segments: [
          { strike: 81, dip: 78, length_km: 32.5391, width_km: 22.1413 },
          { strike: 86.1, dip: 78, length_km: 139.7005, width_km: 29.2753 },
        ],
      }),
    ).toEqual([
      '**Finite fault:** Model plane (segment 1): length 60 km, width 44 km | Segment 1: strike 81°, dip 78°, length 32.5391 km, width 22.1413 km | Segment 2: strike 86.1°, dip 78°, length 139.7005 km, width 29.2753 km',
    ]);
  });

  it('distinguishes missing model fields and unknown segment measurements from zero', () => {
    expect(
      faultLines({
        version_updated: '2014-09-02T14:44:53.313Z',
        segments: [{ strike: 10, width_km: 4 }, {}, { dip: 30, length_km: 7.5 }],
        other_models: [{ code: 'us10004u1y' }, {}],
      }),
    ).toEqual([
      '**Finite fault:** Model plane (segment 1): length not published, width not published | Segment 1: strike 10°, width 4 km | Segment 2: angles and dimensions unknown | Segment 3: dip 30°, length 7.5 km | Updated: 2014-09-02T14:44:53.313Z',
      '**Other finite-fault model:** Code: us10004u1y | Model plane (segment 1): length not published, width not published',
      '**Other finite-fault model:** Model plane (segment 1): length not published, width not published',
    ]);
  });

  it('retires the rupture_* names and gives every model the same fields', () => {
    expect(Object.keys(faultShape).sort()).toEqual([
      'magnitude',
      'magnitude_type',
      'max_slip_m',
      'model_url',
      'other_models',
      'plane_length_km',
      'plane_width_km',
      'review_status',
      'segments',
      'top_depth_km',
      'version_updated',
    ]);
    expect(Object.keys(modelShape()).sort()).toEqual([
      'code',
      'magnitude',
      'magnitude_type',
      'max_slip_m',
      'model_url',
      'plane_length_km',
      'plane_width_km',
      'review_status',
      'segments',
      'top_depth_km',
      'version_updated',
    ]);
    expect(Object.keys(segmentShape()).sort()).toEqual(['dip', 'length_km', 'strike', 'width_km']);
  });

  it('describes the plane as segment 1’s model grid and segment sizes as never summed', () => {
    for (const field of [faultShape.plane_length_km, faultShape.plane_width_km]) {
      expect(field.description).toMatch(/segment 1/);
      expect(field.description).toMatch(/larger than the area that slipped/);
    }
    expect(faultShape.segments.description).toMatch(/never sum/i);
    for (const model of [faultShape, modelShape()]) {
      expect(model.segments.description).toContain('declared segment count');
      expect(model.segments.description).toContain('number of properties');
    }
    for (const field of [segmentShape().length_km, segmentShape().width_km]) {
      expect(field.description).toMatch(/smaller than its model/);
    }
  });

  it('parses a two-model projection as a valid EarthquakeDetailSchema value', () => {
    expect(EarthquakeDetailSchema.parse({ finite_fault: slss })).toStrictEqual({
      finite_fault: slss,
    });
  });
});

describe('ShakeMap maxima and the event mmi are land values (issue #110)', () => {
  const shakemapShape = EarthquakeDetailSchema.shape.shakemap.unwrap().shape;

  it.each([
    ['max_mmi', shakemapShape.max_mmi.description],
    ['max_pga', shakemapShape.max_pga.description],
    ['max_pgv', shakemapShape.max_pgv.description],
    ['mmi', EarthquakeEventSchema.shape.mmi.description],
  ])('describes %s as the strongest modeled shaking on land', (_field, description) => {
    expect(description).toMatch(/\bon land\b/);
    expect(description).toMatch(/offshore .*can be stronger/);
    expect(description).not.toMatch(/across the ShakeMap grid/);
  });

  it('describes a null mmi as no ShakeMap or no intensity on land', () => {
    expect(EarthquakeEventSchema.shape.mmi.description).toMatch(
      /null if no ShakeMap, no intensity on land, or EMSC/i,
    );
  });

  it('labels the ShakeMap maxima on land in content[], published or not', () => {
    expect(
      formatEventDetail({ shakemap: { max_mmi: 4.949, max_pga: 0.038, max_pgv: 6.062 } }),
    ).toContain(
      '**ShakeMap:** Max MMI on land: 4.949 | Max PGA on land: 0.038 g | Max PGV on land: 6.062 cm/s',
    );
    expect(formatEventDetail({ shakemap: { code_version: '4.5.0' } })).toContain(
      '**ShakeMap:** Max MMI on land: not published | Max PGA on land: not published | Max PGV on land: not published | Code version: 4.5.0',
    );
  });

  it('labels the event mmi on land in the Impact line, reported or not', () => {
    expect(formatEvent({ ...fullEvent, mmi: 4.949 })).toContain(
      '**Impact:** DYFI reports: 18000 | ShakeMap MMI on land: 4.949 | CDI: 7.1 | Significance: 1539',
    );
    expect(formatEvent({ ...fullEvent, mmi: null })).toContain(
      '**Impact:** DYFI reports: 18000 | CDI: 7.1 | Significance: 1539 | Not reported: ShakeMap MMI on land',
    );
  });
});

describe('EarthquakeDetailSchema — ShakeMap ground-motion units (issue #30)', () => {
  /** Unwrap the optional shakemap group to reach the leaf field schemas. */
  const shakemapShape = EarthquakeDetailSchema.shape.shakemap.unwrap().shape;

  it('describes max_pga in g, never as a percentage', () => {
    const description = shakemapShape.max_pga.description ?? '';
    expect(description).toMatch(/\bg\b/);
    expect(description).not.toContain('percent');
    expect(description).not.toContain('%g');
  });

  it('renders max_pga with a g suffix, so 0.419 does not read as 0.419 percent of g', () => {
    // 0.419 is the real maxpga USGS published for us6000tjl2; its ShakeMap
    // info.json declares PGA units "g" and the same 0.419 maximum.
    const text = formatEventDetail({ shakemap: { max_pga: 0.419 } }).join('\n');
    expect(text).toContain('Max PGA on land: 0.419 g');
    expect(text).not.toContain('%g');
    expect(text).not.toContain('percent');
  });

  it('keeps the sibling ShakeMap units USGS already agrees with', () => {
    const text = formatEventDetail({
      shakemap: { max_mmi: 7.999, max_pga: 0.419, max_pgv: 34.851 },
    }).join('\n');
    // info.json units: MMI "intensity" (dimensionless), PGV "cms".
    expect(text).toContain('Max MMI on land: 7.999 |');
    expect(text).toContain('Max PGV on land: 34.851 cm/s');
    expect(shakemapShape.max_pgv.description).toContain('cm/s');
    expect(shakemapShape.max_mmi.description).not.toContain('cm/s');
  });

  it('says a missing max_pga is unpublished rather than appending a unit to nothing', () => {
    const text = formatEventDetail({ shakemap: { max_mmi: 4.2 } }).join('\n');
    expect(text).toContain('Max PGA on land: not published |');
    expect(text).not.toContain('not published g');
  });
});

describe('EarthquakeDetailSchema & formatEventDetail — ground_failure estimates (issue #85)', () => {
  const fullGroundFailure: NonNullable<EarthquakeDetailOutput['ground_failure']> = {
    landslide_alert: 'orange',
    landslide: {
      aggregate_hazard: 59,
      hazard_alert: 'orange',
      hazard_1std: [50.73791641254111, 67.59232008309618],
      population: 170,
      population_alert: 'yellow',
      population_1std: [155.03036125719635, 179.0264399783763],
    },
    liquefaction_alert: 'orange',
    liquefaction: {
      aggregate_hazard: 850,
      hazard_alert: 'orange',
      hazard_1std: [810.0862783499688, 889.6562945243137],
      population: 30000,
      population_alert: 'orange',
      population_1std: [27389.767927527817, 33278.365410562896],
    },
  };

  it('validates per-hazard ground_failure estimates and rejects malformed 1-std tuples', () => {
    expect(EarthquakeDetailSchema.safeParse({ ground_failure: fullGroundFailure }).success).toBe(
      true,
    );
    expect(
      EarthquakeDetailSchema.safeParse({
        ground_failure: { landslide: { hazard_1std: [1] } },
      }).success,
    ).toBe(false);
    expect(
      EarthquakeDetailSchema.safeParse({
        ground_failure: { landslide: { population_1std: [1, 2, 3] } },
      }).success,
    ).toBe(false);
  });

  it('renders every ground_failure hazard and population value, alert, and 1-std pair', () => {
    const text = formatEventDetail({ ground_failure: fullGroundFailure }).join('\n');
    for (const fragment of [
      'Landslide alert: orange',
      'aggregate hazard: 59',
      'hazard alert: orange',
      '50.73791641254111',
      '67.59232008309618',
      'population: 170',
      'population alert: yellow',
      '155.03036125719635',
      '179.0264399783763',
      'Liquefaction alert: orange',
      'aggregate hazard: 850',
      '810.0862783499688',
      '889.6562945243137',
      'population: 30000',
      '27389.767927527817',
      '33278.365410562896',
    ]) {
      expect(text, `missing "${fragment}" from ground_failure output`).toContain(fragment);
    }
  });

  it('renders zero-exposure green estimates with 0 values and no fabricated 1-std', () => {
    const text = formatEventDetail({
      ground_failure: {
        landslide_alert: 'green',
        landslide: {
          aggregate_hazard: 0,
          hazard_alert: 'green',
          population: 0,
          population_alert: 'green',
        },
        liquefaction_alert: 'green',
        liquefaction: {
          aggregate_hazard: 0,
          hazard_alert: 'green',
          population: 0,
          population_alert: 'green',
        },
      },
    }).join('\n');
    expect(text).toContain('aggregate hazard: 0');
    expect(text).toContain('population: 0');
    expect(text).not.toContain('1-std');
  });

  it('renders a single hazard or estimates without overall alerts cleanly', () => {
    const text = formatEventDetail({
      ground_failure: {
        landslide: { aggregate_hazard: 0.091, population: 34 },
      },
    }).join('\n');
    expect(text).toContain(
      'Landslide alert: not published (aggregate hazard: 0.091 km²; population: 34)',
    );
    expect(text).toContain('Liquefaction alert: not published');
  });

  it('escapes markdown-special characters in ground_failure alert colors', () => {
    const text = formatEventDetail({
      ground_failure: {
        landslide_alert: '*orange*',
        landslide: { hazard_alert: 'a|b', population_alert: '<script>' },
      },
    }).join('\n');
    expect(text).toContain('\\*orange\\*');
    expect(text).toContain('a\\|b');
    expect(text).toContain('\\<script>');
  });
});

describe('EarthquakeDetailSchema & include schemas — dyfi_places and PAGER versions (issues #84, #86)', () => {
  it('renders detail.losspager.version_updated only when published', () => {
    const withTs = formatEventDetail({
      losspager: {
        alert_level: 'orange',
        version_updated: '2026-11-03T16:39:48.986Z',
        report_url: 'https://earthquake.usgs.gov/onepager.pdf',
      },
    }).join('\n');
    expect(withTs).toContain(
      '**PAGER:** Alert level: orange | Updated: 2026-11-03T16:39:48.986Z | Report:',
    );

    const withoutTs = formatEventDetail({
      losspager: { alert_level: 'orange' },
    }).join('\n');
    expect(withoutTs).toContain('**PAGER:** Alert level: orange');
    expect(withoutTs).not.toContain('Updated:');
  });

  it('validates DyfiPlacesSchema, PagerEstimatesSchema metadata, and PagerVersionsSchema', () => {
    expect(
      DyfiPlacesSchema.safeParse({
        place_count: 1,
        response_count: 2,
        places: [
          {
            place: 'San Juan, PR 00926',
            cdi: 4.7,
            responses: 2,
            distance_km: 1988,
            latitude: 18.3469,
            longitude: -66.06,
            std_dev: 0.32,
            suspect: true,
          },
        ],
      }).success,
    ).toBe(true);
    expect(
      DyfiPlacesSchema.safeParse({
        place_count: 1,
        response_count: 2,
        places: [
          {
            place: 'Bad suspect',
            cdi: 4.7,
            responses: 2,
            distance_km: 10,
            latitude: 0,
            longitude: 0,
            suspect: false,
          },
        ],
      }).success,
    ).toBe(false);

    expect(
      PagerEstimatesSchema.safeParse({
        version_updated: '2026-08-10T13:23:23.447Z',
        alert_level: 'orange',
        fatality: { level: 'orange', bins: [{ min: 0, max: 1, probability: 0.5 }] },
        economic: { level: 'orange', bins: [{ min: 0, max: 1, probability: 0.5 }] },
        exposure: { mmi: [5], population: [10], countries: [] },
      }).success,
    ).toBe(true);

    expect(
      PagerVersionsSchema.safeParse([
        { version_updated: '2026-08-10T12:57:44.943Z', alert_level: 'pending' },
        { version_updated: '2026-08-10T13:23:23.447Z', alert_level: 'orange' },
      ]).success,
    ).toBe(true);
  });

  it('renders dyfi_places and pager_versions tables and falls back to jsonBlock on line breaks', () => {
    const tableText = formatEventIncludes({
      dyfi_places: {
        place_count: 2,
        response_count: 3,
        places: [
          {
            place: 'A|B',
            cdi: 7.9,
            responses: 1,
            distance_km: 29,
            latitude: 7.73,
            longitude: -80.54,
            std_dev: 0.33,
            suspect: true,
          },
          {
            place: 'San Juan, PR 00926',
            cdi: 4.7,
            responses: 2,
            distance_km: 1988,
            latitude: 18.3469,
            longitude: -66.06,
          },
        ],
      },
      pager_versions: [
        { version_updated: '2026-08-10T12:57:44.943Z', alert_level: 'pending' },
        { version_updated: '2026-08-10T13:23:23.447Z', alert_level: 'orange' },
      ],
    }).join('\n');
    expect(tableText).toContain(
      '### DYFI intensities by place (places: 2, reports: 3, highest CDI first)',
    );
    expect(tableText).toContain('| A\\|B | 7.9 | 1 | 29 | 7.73 | -80.54 | 0.33 | true |');
    expect(tableText).toContain('| San Juan, PR 00926 | 4.7 | 2 | 1988 | 18.3469 | -66.06 |  |  |');
    expect(tableText).toContain('### PAGER version history (2, oldest first)');
    expect(tableText).toContain('| 2026-08-10T12:57:44.943Z | pending |');
    expect(tableText).toContain('| 2026-08-10T13:23:23.447Z | orange |');

    const jsonFallback = formatEventIncludes({
      dyfi_places: {
        place_count: 1,
        response_count: 1,
        places: [
          {
            place: 'Line 1\nLine 2',
            cdi: 5,
            responses: 1,
            distance_km: 10,
            latitude: 1,
            longitude: 2,
          },
        ],
      },
      pager_versions: [{ version_updated: '2026-08-10T12:57:44.943Z', alert_level: 'a\nb' }],
    }).join('\n');
    expect(jsonFallback).toContain('```json');
    expect(jsonFallback).toContain('Line 1\\nLine 2');
    expect(jsonFallback).toContain('a\\nb');
  });
});

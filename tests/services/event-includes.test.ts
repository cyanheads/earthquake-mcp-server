/**
 * @fileoverview Tests for the opt-in include groups of a USGS event lookup — origins,
 * magnitudes, arrivals, and the aftershock forecast — at the service seam, with the
 * real fetch/retry path running against captures trimmed from live USGS responses.
 * @module tests/services/event-includes.test
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { projectAftershockForecast } from '@/services/usgs/aftershock-forecast.js';
import { normalizeIncludeGroups } from '@/services/usgs/event-includes.js';
import { projectPagerEstimates } from '@/services/usgs/pager-estimates.js';
import { parsePhaseData, projectArrivals, projectMagnitudes } from '@/services/usgs/quakeml.js';
import { EVENT_INCLUDE_GROUPS, type EventIncludeGroup } from '@/services/usgs/types.js';
import { UsgsService } from '@/services/usgs/usgs-service.js';
import {
  delayedResponse,
  fixture,
  hang,
  oafRevision,
  pagerFiles,
  stubUsgsEvent,
} from '../helpers/usgs-fetch-stub.js';

const service = (timeoutMs = 5000) =>
  new UsgsService({} as AppConfig, {} as StorageService, 'https://earthquake.usgs.gov', timeoutMs);

const lookup = (eventId: string, include: readonly EventIncludeGroup[], ctx?: Context) =>
  service().getEvent(eventId, ctx ?? (createMockContext() as Context), include);

const phaseData = (name: string) => parsePhaseData(fixture(name));

/** The PAGER content-file captures of one event, as the projection receives them. */
const pagerText = (eventId: string) => ({
  alerts: fixture(`${eventId}.pager.alerts.json`),
  exposures: fixture(`${eventId}.pager.exposures.json`),
  comments: fixture(`${eventId}.pager.comments.json`),
});

/** The us6000u18k detail capture with its `losspager` content list edited. */
const u18kWithPagerContents = (edit: (contents: Record<string, unknown>) => void) => {
  const detail = JSON.parse(fixture('us6000u18k.detail.json'));
  edit(detail.properties.products.losspager[0].contents);
  return () => Response.json(detail);
};

const pagerUrl = (file: string) =>
  `https://earthquake.usgs.gov/product/losspager/us6000u18k/us/1793723988986/${file}`;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('include normalization', () => {
  it('dedupes and orders requested groups canonically', () => {
    expect(EVENT_INCLUDE_GROUPS).toEqual([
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
    ]);
    expect(
      normalizeIncludeGroups([
        'dyfi_places',
        'aftershock_forecast',
        'arrivals',
        'arrivals',
        'origins',
      ]),
    ).toEqual(['origins', 'arrivals', 'aftershock_forecast', 'dyfi_places']);
    expect(normalizeIncludeGroups(undefined)).toEqual([]);
  });

  it('reports missing products in canonical order only when requested', async () => {
    stubUsgsEvent('us7000tumt', {}, () => {
      const detail = JSON.parse(fixture('us7000tumt.detail.json'));
      delete detail.properties.products;
      return Response.json(detail);
    });
    const result = await lookup('us7000tumt', [
      'shake_alert',
      'aftershock_forecast',
      'origins',
      'city_shaking',
    ]);
    expect(result.unavailable_includes).toEqual([
      { group: 'origins', reason: 'not_published' },
      { group: 'aftershock_forecast', reason: 'not_published' },
      { group: 'city_shaking', reason: 'not_published' },
      { group: 'shake_alert', reason: 'not_published' },
    ]);
    expect(await lookup('us7000tumt', [])).not.toHaveProperty('unavailable_includes');
  });
});

describe('origins — from the detail response, no extra request', () => {
  it('builds IDs only from complete string pairs and preserves leading zeros', async () => {
    const detail = JSON.parse(fixture('ci38457511.detail.json'));
    detail.properties.products.origin = [
      { eventsource: 'at', eventsourcecode: '00pu7alg' },
      { eventsource: 'at' },
      { eventsourcecode: '00pu7alg' },
      { eventsource: ' ', eventsourcecode: '00pu7alg' },
      { eventsource: 'at', eventsourcecode: '' },
      { eventsource: 1, eventsourcecode: '00pu7alg' },
      { eventsource: 'at', eventsourcecode: 123 },
      undefined,
    ].map((properties) => ({ source: 'at', code: 'product', properties }));
    const { urls } = stubUsgsEvent('ci38457511', {}, () => Response.json(detail));
    const { origins } = await lookup('ci38457511', ['origins']);
    expect(urls).toHaveLength(1);
    expect(origins).toHaveLength(8);
    expect(origins?.[0]).toEqual({ source: 'at', event_id: 'at00pu7alg', is_preferred: true });
    for (const row of origins?.slice(1) ?? []) {
      expect(row).toEqual({ source: 'at', is_preferred: false });
    }
  });

  it('returns every origin product, preferred first, with sparse fields absent', async () => {
    const { urls } = stubUsgsEvent('ci38457511');
    const result = await lookup('ci38457511', ['origins']);

    expect(urls).toHaveLength(1);
    expect(result.unavailable_includes).toBeUndefined();
    const origins = result.origins ?? [];
    expect(origins.map((o) => [o.source, o.event_id, o.is_preferred, o.depth_km])).toEqual([
      ['ci', 'ci38457511', true, 8],
      ['us', 'us70004bn0', false, 8],
      ['pt', 'pt19187000', false, 100],
      ['at', 'at00pu7alg', false, 100],
      ['us', 'iscgem616203758', false, 11.4],
    ]);
    expect(origins[0]).toEqual({
      source: 'ci',
      event_id: 'ci38457511',
      is_preferred: true,
      time: '2019-07-06T03:19:53.040Z',
      latitude: 35.7695,
      longitude: -117.5993333,
      depth_km: 8,
      depth_type: 'operator assigned',
      magnitude: 7.1,
      magnitude_type: 'mw',
      magnitude_error: 0.028,
      review_status: 'reviewed',
      evaluation_status: 'final',
      num_stations_used: 77,
      num_phases_used: 85,
      azimuthal_gap_deg: 43,
      standard_error_s: 0.22,
      minimum_distance_deg: 0.04616,
      horizontal_error_km: 0.19,
      depth_error_km: 31.61,
    });
    // pt publishes no evaluation status, error fields, or depth type; at omits evaluation
    // status, and its zero distance and errors are placeholders, left absent.
    for (const key of [
      'evaluation_status',
      'horizontal_error_km',
      'depth_error_km',
      'depth_type',
    ]) {
      expect(origins[2]).not.toHaveProperty(key);
    }
    expect(origins[2]?.azimuthal_gap_deg).toBe(86.39999308800056);
    for (const key of [
      'evaluation_status',
      'minimum_distance_deg',
      'horizontal_error_km',
      'depth_error_km',
    ]) {
      expect(origins[3]).not.toHaveProperty(key);
    }
  });

  it('is not_published when the event carries no origin product', async () => {
    const detail = JSON.parse(fixture('us6000m0yg.detail.json'));
    delete detail.properties.products.origin;
    const { urls } = stubUsgsEvent('us6000m0yg', {}, () => Response.json(detail));
    const result = await lookup('us6000m0yg', ['origins']);
    expect(urls).toHaveLength(1);
    expect(result).not.toHaveProperty('origins');
    expect(result.unavailable_includes).toEqual([{ group: 'origins', reason: 'not_published' }]);
  });
});

describe('origins — placeholder location quality from at (issue #112)', () => {
  type OriginFields = Record<string, string>;

  /** The ci38457511 capture with its origin list replaced, looked up for `origins`. */
  const originsFor = async (products: { source: string; properties: OriginFields }[]) => {
    const detail = JSON.parse(fixture('ci38457511.detail.json'));
    detail.properties.products.origin = products;
    stubUsgsEvent('ci38457511', {}, () => Response.json(detail));
    return (await lookup('ci38457511', ['origins'])).origins ?? [];
  };

  /** The three location-quality fields a row carries, and only those. */
  const quality = (row: object) =>
    Object.fromEntries(
      Object.entries(row).filter(([key]) =>
        ['minimum_distance_deg', 'horizontal_error_km', 'depth_error_km'].includes(key),
      ),
    );

  /** Every form `at` publishes, from the full `catalog=at` history, plus its real values. */
  const forms: OriginFields[] = [
    { 'minimum-distance': '0E+61', 'horizontal-error': '0', 'vertical-error': '0' },
    { 'minimum-distance': '0', 'horizontal-error': '0.0', 'vertical-error': '0.0' },
    { 'minimum-distance': '0.0' },
    { 'minimum-distance': '0.01616968' },
    { 'minimum-distance': '4.673036', 'horizontal-error': '0', 'vertical-error': '0' },
    { 'minimum-distance': '8.982255' },
    { 'minimum-distance': '0.01257641' },
    { 'minimum-distance': '8.98225453', 'horizontal-error': '10' },
    { 'vertical-error': '3.7' },
  ];

  it('keeps every published zero and the at constant from any other network', async () => {
    for (const source of ['ak', 'ok', 'us', 'ci']) {
      const origins = await originsFor(forms.map((properties) => ({ source, properties })));
      expect(origins.map(quality)).toEqual([
        { minimum_distance_deg: 0, horizontal_error_km: 0, depth_error_km: 0 },
        { minimum_distance_deg: 0, horizontal_error_km: 0, depth_error_km: 0 },
        { minimum_distance_deg: 0 },
        { minimum_distance_deg: 0.01616968 },
        { minimum_distance_deg: 4.673036, horizontal_error_km: 0, depth_error_km: 0 },
        { minimum_distance_deg: 8.982255 },
        { minimum_distance_deg: 0.01257641 },
        { minimum_distance_deg: 8.98225453, horizontal_error_km: 10 },
        { depth_error_km: 3.7 },
      ]);
    }
  });

  it('omits the placeholders an at origin publishes and keeps its real values', async () => {
    const origins = await originsFor(forms.map((properties) => ({ source: 'at', properties })));
    expect(origins.map(quality)).toEqual([
      {},
      {},
      {},
      {},
      { minimum_distance_deg: 4.673036 },
      { minimum_distance_deg: 8.982255 },
      { minimum_distance_deg: 0.01257641 },
      { minimum_distance_deg: 8.98225453, horizontal_error_km: 10 },
      { depth_error_km: 3.7 },
    ]);
  });

  it('drops the at placeholders of a real capture and leaves its other rows alone', async () => {
    stubUsgsEvent('us6000qw60');
    const origins = (await lookup('us6000qw60', ['origins'])).origins ?? [];
    expect(origins.map((row) => [row.source, quality(row)])).toEqual([
      ['us', { minimum_distance_deg: 1.102, horizontal_error_km: 6.78, depth_error_km: 1.784 }],
      ['at', {}],
      ['pt', {}],
    ]);
  });
});

describe('published magnitude uncertainty (issue #113)', () => {
  const magnitudesOf = (xml: string) => projectMagnitudes(parsePhaseData(xml));

  it('reads uncertainty and confidence level from each mag element', () => {
    const m0xl = projectMagnitudes(phaseData('us6000m0xl.phase-data.xml'));
    expect(m0xl.map((m) => [m.type, m.value, m.uncertainty, m.confidence_level])).toEqual([
      ['mb', 6.9, 0.022, 90],
      ['Ms_20', 7.2, 0.021, 90],
      ['Mww', 7.5, 0.034, 90],
    ]);
  });

  it('leaves an unpublished uncertainty or confidence level absent, per magnitude', () => {
    const ci = projectMagnitudes(phaseData('ci38457511.phase-data.xml'));
    expect(ci.map((m) => [m.type, m.uncertainty])).toEqual([
      ['Mh', undefined],
      ['Ml', 0.155],
      ['Mw', 0.028],
      ['Mlr', 0.78],
      ['Me', 0.279],
    ]);
    expect(ci[0]).not.toHaveProperty('uncertainty');
    for (const magnitude of ci) expect(magnitude).not.toHaveProperty('confidence_level');
  });

  it('keeps a published zero and drops a blank or unparseable value', () => {
    const xml = fixture('aka2026ycqcxo.phase-data.xml');
    expect(magnitudesOf(xml)).toEqual([
      {
        type: 'ML',
        value: 2.7,
        uncertainty: 0,
        station_count: 10,
        agency: 'AK',
        is_preferred: true,
      },
    ]);
    for (const published of ['<uncertainty></uncertainty>', '<uncertainty>n/a</uncertainty>']) {
      const [magnitude] = magnitudesOf(xml.replace('<uncertainty>0.0</uncertainty>', published));
      expect(magnitude).toEqual({
        type: 'ML',
        value: 2.7,
        station_count: 10,
        agency: 'AK',
        is_preferred: true,
      });
    }
    const zeroLevel = fixture('us6000m0yg.phase-data.xml').replace(
      '<confidenceLevel>90</confidenceLevel>',
      '<confidenceLevel>0</confidenceLevel>',
    );
    expect(magnitudesOf(zeroLevel)[0]).toMatchObject({ uncertainty: 0.085, confidence_level: 0 });
  });

  it("carries each origin product's magnitude-error, zero included", async () => {
    stubUsgsEvent('ci38457511');
    const origins = (await lookup('ci38457511', ['origins'])).origins ?? [];
    expect(origins.map((o) => [o.source, o.magnitude_type, o.magnitude_error])).toEqual([
      ['ci', 'mw', 0.028],
      ['us', 'mww', 0.028],
      ['pt', 'Mi', undefined],
      ['at', 'Mi', undefined],
      ['us', 'mw', 0.1],
    ]);
    expect(origins[2]).not.toHaveProperty('magnitude_error');
    expect(origins[3]).not.toHaveProperty('magnitude_error');

    const { urls } = stubUsgsEvent('aka2026ycqcxo', {
      'phase-data': 'aka2026ycqcxo.phase-data.xml',
    });
    const result = await lookup('aka2026ycqcxo', ['origins', 'magnitudes']);
    expect(urls).toHaveLength(2);
    expect(result.origins?.[0]).toMatchObject({ source: 'ak', magnitude: 2.7, magnitude_error: 0 });
    expect(result.magnitudes?.[0]).toMatchObject({ type: 'ML', value: 2.7, uncertainty: 0 });
  });
});

describe('moment_tensors — from the detail response, no extra request (issue #111)', () => {
  it('returns every moment-tensor product, preferred first, without the internal tensor', async () => {
    // us6000u18k also carries an internal-moment-tensor at 40.5 km under the Mww's code.
    const { urls } = stubUsgsEvent('us6000u18k');
    const result = await lookup('us6000u18k', ['moment_tensors']);
    expect(urls).toHaveLength(1);
    expect(result.unavailable_includes).toBeUndefined();
    expect(result.moment_tensors).toEqual([
      {
        source: 'us',
        solution_source: 'us',
        code: 'us_6000u18k_mww',
        is_preferred: true,
        magnitude: 7.7,
        magnitude_type: 'Mww',
        derived_depth_km: 13.5,
        scalar_moment_nm: 3.77e20,
        percent_double_couple: 0.7789,
        nodal_plane_1: { strike: 25.21, dip: 74.77, rake: -155.3 },
        nodal_plane_2: { strike: 288.32, dip: 66.22, rake: -16.68 },
        review_status: 'reviewed',
        version_updated: '2026-10-09T18:27:59.040Z',
      },
      {
        source: 'us',
        solution_source: 'us',
        code: 'us_6000u18k_mwc',
        is_preferred: false,
        magnitude: 7.7,
        magnitude_type: 'Mwc',
        derived_depth_km: 10,
        scalar_moment_nm: 3.89e20,
        percent_double_couple: 0.8636,
        nodal_plane_1: { strike: 26.64, dip: 73.44, rake: -146.56 },
        nodal_plane_2: { strike: 285.98, dip: 58.11, rake: -19.62 },
        review_status: 'reviewed',
        version_updated: '2026-10-10T14:15:06.040Z',
      },
    ]);
    expect(result.detail?.moment_tensor).toMatchObject({
      derived_depth_km: 13.5,
      magnitude_type: 'Mww',
      nodal_planes_from: { code: 'us_6000u18k_mww' },
    });
  });

  it('is not_published on a focal-mechanism-only event, whose detail keeps the focal planes', async () => {
    const { urls } = stubUsgsEvent('ci41567984');
    const result = await lookup('ci41567984', ['moment_tensors']);
    expect(urls).toHaveLength(1);
    expect(result).not.toHaveProperty('moment_tensors');
    expect(result.unavailable_includes).toEqual([
      { group: 'moment_tensors', reason: 'not_published' },
    ]);
    expect(result.detail?.moment_tensor).toMatchObject({
      nodal_plane_1: { strike: 265, dip: 40, rake: 113 },
      nodal_plane_2: { strike: 56, dip: 54, rake: 72 },
      nodal_planes_from: { product: 'focal-mechanism', source: 'ci', code: 'ci41567984_fm1' },
    });
  });
});

describe('QuakeML projection', () => {
  it('projects event magnitudes with the preferred one flagged', () => {
    expect(projectMagnitudes(phaseData('us6000m0yg.phase-data.xml'))).toEqual([
      {
        type: 'mb',
        value: 5.1,
        uncertainty: 0.085,
        confidence_level: 90,
        station_count: 45,
        evaluation_mode: 'manual',
        evaluation_status: 'reviewed',
        agency: 'us',
        is_preferred: true,
      },
    ]);
    const m0xl = projectMagnitudes(phaseData('us6000m0xl.phase-data.xml'));
    expect(m0xl.map((m) => [m.type, m.value, m.is_preferred])).toEqual([
      ['mb', 6.9, false],
      ['Ms_20', 7.2, false],
      ['Mww', 7.5, true],
    ]);
  });

  it('leaves sparse magnitude fields absent rather than defaulted', () => {
    expect(projectMagnitudes(phaseData('ak20419010.phase-data.xml'))).toEqual([
      { type: 'mw', value: 7.1, is_preferred: true },
    ]);
    expect(projectMagnitudes(phaseData('aka2026viylbm.phase-data.xml'))).toEqual([
      {
        type: 'ML',
        value: 3,
        uncertainty: 0.1,
        station_count: 101,
        agency: 'AK',
        is_preferred: true,
      },
    ]);
  });

  it('joins arrivals to picks and sorts them by distance, not document order', () => {
    const arrivals = projectArrivals(phaseData('us6000m0yg.phase-data.xml'));
    // Document order is 17.38°, 150.6°, 39.12°, 1.367°, 7.359°.
    expect(arrivals.map((a) => a.distance_deg)).toEqual([
      1.3667, 7.35893, 17.3807, 39.1215, 150.607,
    ]);
    expect(arrivals[0]).toEqual({
      network: 'IM',
      station: 'MJAR',
      location: 'F0',
      channel: 'HHZ',
      phase: 'Pn',
      time: '2024-01-01T09:45:50.69Z',
      time_residual_s: -0.68,
      distance_deg: 1.3667,
      azimuth_deg: 157.748,
      time_weight: 1.22,
    });
  });

  it("returns only the preferred origin's arrivals when several origins carry them", () => {
    const event = phaseData('ci38457511.phase-data.xml');
    // The trimmed document keeps three arrivals on each of three origins.
    const all = fixture('ci38457511.phase-data.xml').match(/<arrival\b/g) ?? [];
    expect(all).toHaveLength(9);
    const arrivals = projectArrivals(event);
    expect(arrivals.map((a) => [a.station, a.channel, a.phase])).toEqual([
      ['TOW2', 'HHZ', 'P'],
      ['TOW2', 'HNN', 'S'],
      ['SRT', 'HHZ', 'P'],
    ]);
  });

  it('reads offset-less pick times as UTC and emits them with Z', () => {
    const times = projectArrivals(phaseData('ci41567984.phase-data.xml')).map((a) => a.time);
    expect(times).toEqual([
      '2026-10-28T02:41:47.79Z',
      '2026-10-28T02:41:40.60Z',
      '2026-10-28T02:41:51.03Z',
      '2026-10-28T02:41:42.62Z',
    ]);
    expect(fixture('ci41567984.phase-data.xml')).toContain('<value>2026-10-28T02:41:51.03</value>');
  });

  it('leaves an unpublished location code absent', () => {
    const arrivals = projectArrivals(phaseData('aka2026viylbm.phase-data.xml'));
    expect(arrivals).toHaveLength(6);
    for (const arrival of arrivals) expect(arrival).not.toHaveProperty('location');
    expect(arrivals[0]?.station).toBe('BRSE');
  });

  it('refuses a document whose preferred origin is missing', () => {
    const xml = fixture('us6000m0yg.phase-data.xml').replace(
      /<preferredOriginID>[^<]*<\/preferredOriginID>/,
      '<preferredOriginID>quakeml:us.anss.org/origin/other</preferredOriginID>',
    );
    expect(() => projectArrivals(parsePhaseData(xml))).toThrow(/preferred origin/);
    // Magnitudes do not depend on the preferred origin.
    expect(projectMagnitudes(parsePhaseData(xml))).toHaveLength(1);
  });

  it.each([
    ['plain text', 'not xml at all'],
    [
      'XML without an event',
      '<?xml version="1.0"?><q:quakeml xmlns:q="x"><eventParameters/></q:quakeml>',
    ],
  ])('rejects %s', (_label, body) => {
    expect(() => parsePhaseData(body)).toThrow();
  });
});

describe('aftershock forecast projection', () => {
  const circle = {
    regionType: 'circle',
    regionCenterLat: 0,
    regionCenterLon: 0,
    regionRadius: 10,
  };

  it.for([
    undefined,
    null,
    'invalid',
    [],
    {},
    { ...circle, regionType: 'rectangle' },
    { ...circle, regionType: undefined },
    { ...circle, regionCenterLat: undefined },
    { ...circle, regionCenterLon: null },
    { ...circle, regionRadius: '10' },
    { ...circle, regionCenterLat: -90.1 },
    { ...circle, regionCenterLat: 90.1 },
    { ...circle, regionCenterLon: -180.1 },
    { ...circle, regionCenterLon: 180.1 },
    { ...circle, regionRadius: 0 },
    { ...circle, regionRadius: -1 },
    { ...circle, regionRadius: 20001.7 },
  ])('keeps the forecast without a circle for parameters %j', (parameters) => {
    const raw = JSON.parse(fixture('us6000u18k.forecast.json'));
    raw.model.parameters = parameters;
    const forecast = projectAftershockForecast(JSON.stringify(raw));
    expect(forecast).not.toHaveProperty('region');
    expect(forecast.model).toBe('Epidemic-Type aftershock model (Bayesian Combination)');
    expect(forecast.windows[1]?.bins[2]?.probability).toBe(0.3919);
  });

  it.each([
    [-90, -180, 20001.6],
    [90, 180, 0.01],
    [0, 0, 10],
  ] as const)('projects the circle at %s, %s with radius %s km', (latitude, longitude, radius) => {
    const raw = JSON.parse(fixture('us6000u18k.forecast.json'));
    raw.model.parameters = {
      ...circle,
      regionCenterLat: latitude,
      regionCenterLon: longitude,
      regionRadius: radius,
    };
    expect(projectAftershockForecast(JSON.stringify(raw)).region).toEqual({
      latitude,
      longitude,
      radius_km: radius,
    });
  });

  it('projects sparse observed thresholds and the named model without inventing counts', () => {
    const raw = JSON.parse(fixture('us6000qw60.forecast.json'));
    raw.observations = [
      { magnitude: 3, count: 126 },
      { magnitude: 5, count: 80 },
      { magnitude: 7, count: 0 },
    ];
    raw.model = {
      name: 'Epidemic-Type aftershock model (Bayesian Combination)',
      parameters: { ignored: 1 },
    };
    const forecast = projectAftershockForecast(JSON.stringify(raw));
    expect(forecast.observed).toEqual([
      { magnitude: 3, count: 126 },
      { magnitude: 5, count: 80 },
      { magnitude: 7, count: 0 },
    ]);
    expect(forecast.model).toBe('Epidemic-Type aftershock model (Bayesian Combination)');
    delete raw.model;
    delete raw.observations;
    expect(projectAftershockForecast(JSON.stringify(raw))).not.toHaveProperty('observed');
    expect(projectAftershockForecast(JSON.stringify(raw))).not.toHaveProperty('model');
  });

  it('returns every window and bin in upstream order with ISO times', () => {
    const forecast = projectAftershockForecast(fixture('us6000u18k.forecast.json'));
    expect(forecast).toMatchObject({
      advisory_window: '1 Month',
      created: '2026-10-26T15:54:39.480Z',
      expires: '2027-10-27T02:21:23.226Z',
      next_update: '2026-11-02T16:00:28.116Z',
      region: { latitude: 7.5532, longitude: -80.7496, radius_km: 381.6 },
    });
    expect(forecast.windows.map((w) => w.label)).toEqual(['1 Day', '1 Week', '1 Month', '1 Year']);
    const week = forecast.windows[1];
    expect(week).toMatchObject({
      start: '2026-10-26T16:00:28.116Z',
      end: '2026-11-02T16:00:28.116Z',
      above_mainshock: { magnitude: 7.7, probability: 0.001 },
    });
    expect(week?.bins.map((b) => b.magnitude)).toEqual([3, 4, 5, 6, 7, 8]);
    expect(week?.bins[2]).toEqual({
      magnitude: 5,
      probability: 0.3919,
      count_median: 0,
      count_p95_min: 0,
      count_p95_max: 3,
    });
    expect(week?.bins[3]?.probability).toBe(0.0479);
  });

  it('takes bin magnitudes from the file and omits a next update upstream dropped', () => {
    expect(
      projectAftershockForecast(fixture('nc75458907.forecast.json')).windows[0]?.bins.map(
        (b) => b.magnitude,
      ),
    ).toEqual([3, 4, 5, 6, 7]);
    const ended = projectAftershockForecast(fixture('us6000qw60.forecast.json'));
    expect(ended).not.toHaveProperty('next_update');
    expect(ended.advisory_window).toBe('1 Year');
  });

  it('omits above_mainshock and bin counts when upstream does', () => {
    const raw = JSON.parse(fixture('us6000qw60.forecast.json'));
    delete raw.forecast[0].aboveMainshockMag;
    delete raw.forecast[0].bins[0].median;
    raw.forecast[0].bins[0].p95maximum = null;
    const forecast = projectAftershockForecast(JSON.stringify(raw));
    expect(forecast.windows[0]).not.toHaveProperty('above_mainshock');
    expect(forecast.windows[0]?.bins[0]).not.toHaveProperty('count_median');
    expect(forecast.windows[0]?.bins[0]).not.toHaveProperty('count_p95_max');
    expect(forecast.windows[0]?.bins[0]).toHaveProperty('count_p95_min');
  });

  it.each([
    ['non-JSON', '<html>busy</html>'],
    [
      'a missing window list',
      JSON.stringify({ advisoryTimeFrame: '1 Week', creationTime: 1, expireTime: 2 }),
    ],
    [
      'a string probability',
      fixture('nc75458907.forecast.json').replace(
        /"probability":\s*0\.002061/,
        '"probability":"0.002061"',
      ),
    ],
  ])('rejects %s', (_label, body) => {
    expect(() => projectAftershockForecast(body)).toThrow();
  });
});

describe('PAGER projection', () => {
  it('keeps regional context separate from impact, trimming only the outside', () => {
    const files = pagerText('us6000u18k');
    expect(projectPagerEstimates(files).context).toEqual({
      building_vulnerability: expect.stringContaining('unreinforced brick masonry'),
      past_earthquake: expect.stringContaining('Valle de la Estrella'),
      secondary_hazards: expect.stringContaining('tsunamis, landslides and liquefaction'),
    });
    expect(projectPagerEstimates(pagerText('us6000u214')).context).toEqual({
      building_vulnerability: 'There are likely to be no affected structures in this region.',
      past_earthquake:
        'There were no earthquakes with significant population exposure to shaking within a 400 km radius of this event.',
    });
    const comments = JSON.stringify({
      struct_comment: '  One  two\nthree  ',
      secondary_comment: null,
    });
    const projected = projectPagerEstimates({ ...files, comments });
    expect(projected.context).toEqual({ building_vulnerability: 'One  two\nthree' });
    expect(projected).not.toHaveProperty('impact');
    const blank = JSON.stringify({ historical_comment: '   ', secondary_comment: null });
    expect(projectPagerEstimates({ ...files, comments: blank })).not.toHaveProperty('context');
  });

  it('keeps the original wording and order of nonblank impact statements', () => {
    const pager = projectPagerEstimates({
      ...pagerText('us6000u18k'),
      comments: JSON.stringify({ impact1: '  First  ', impact2: 'Second\nline' }),
    });
    expect(pager.impact).toEqual(['  First  ', 'Second\nline']);
  });

  it('projects both alerts with every bracket, the impact statements, and every exposure row', () => {
    const pager = projectPagerEstimates(pagerText('us6000u18k'));
    expect(pager.fatality.level).toBe('yellow');
    // Bounds are strings upstream ("1", "10"); the projection emits numbers.
    expect(pager.fatality.bins).toEqual([
      { min: 0, max: 1, color: 'green', probability: 0.11227771547768949 },
      { min: 1, max: 10, color: 'yellow', probability: 0.33828893378760094 },
      { min: 10, max: 100, color: 'yellow', probability: 0.3824232389419826 },
      { min: 100, max: 1000, color: 'orange', probability: 0.14713455883818316 },
      { min: 1000, max: 10000, color: 'red', probability: 0.01904966073673453 },
      { min: 10000, max: 100000, color: 'red', probability: 0.0008145599592240815 },
      { min: 100000, max: 10000000, color: 'red', probability: 1.1332245432704724e-5 },
    ]);
    expect(pager.economic.level).toBe('orange');
    expect(pager.economic.bins).toHaveLength(7);
    expect(pager.economic.bins[3]).toEqual({
      min: 100,
      max: 1000,
      color: 'orange',
      probability: 0.35322181682545284,
    });
    expect(pager.impact).toEqual([
      'Orange alert for economic losses. Significant damage is likely and the disaster is potentially widespread. Estimated economic losses are 0-2% GDP of Panama. Past events with this alert level have required a regional or national level response.',
      'Yellow alert for shaking-related fatalities. Some casualties are possible.',
    ]);
    expect(pager.exposure.mmi).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(pager.exposure.population).toEqual([
      0, 0, 3221021, 1877984, 2595241, 555396, 140964, 11406, 0, 0,
    ]);
    expect(pager.exposure.countries.map((row) => row.country_code)).toEqual([
      'CO',
      'CR',
      'NI',
      'PA',
    ]);
    // An all-zero country row is relayed, not dropped.
    expect(pager.exposure.countries[2]).toEqual({
      country_code: 'NI',
      population: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    });
    expect(pager.exposure.countries[3]?.population[6]).toBe(140964);
  });

  it('drops a blank impact statement and keeps an empty country list', () => {
    const pager = projectPagerEstimates(pagerText('us6000u214'));
    expect(fixture('us6000u214.pager.comments.json')).toContain('"impact2": ""');
    expect(pager.impact).toEqual([
      'Green alert for shaking-related fatalities and economic losses. There is a low likelihood of casualties and damage.',
    ]);
    expect(pager.exposure.countries).toEqual([]);
    expect(pager.exposure.population).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect([pager.fatality.level, pager.economic.level]).toEqual(['green', 'green']);
  });

  it('leaves impact absent without a comments file or without a nonblank statement', () => {
    const { alerts, exposures } = pagerText('us6000u18k');
    expect(projectPagerEstimates({ alerts, exposures })).not.toHaveProperty('impact');
    const blank = JSON.stringify({ impact1: '  ', impact2: '', struct_comment: 'kept out' });
    expect(projectPagerEstimates({ alerts, exposures, comments: blank })).not.toHaveProperty(
      'impact',
    );
  });

  it('leaves an unpublished alert level or bracket color absent rather than defaulted', () => {
    const raw = JSON.parse(fixture('us6000u18k.pager.alerts.json'));
    delete raw.fatality.level;
    raw.economic.bins[0].color = null;
    const pager = projectPagerEstimates({
      ...pagerText('us6000u18k'),
      alerts: JSON.stringify(raw),
    });
    expect(pager.fatality).not.toHaveProperty('level');
    expect(pager.fatality.bins).toHaveLength(7);
    expect(pager.economic.bins[0]).toEqual({ min: 0, max: 1, probability: 0.008150438623064488 });
  });

  const alerts = fixture('us6000u18k.pager.alerts.json');
  const withAlerts = (text: string) => ({ ...pagerText('us6000u18k'), alerts: text });

  it.each([
    ['non-JSON alerts', withAlerts('<html>busy</html>')],
    [
      'an unparseable bracket bound',
      withAlerts(
        alerts.replace(
          '"max": "10000000", "probability": 0.0137',
          '"max": "", "probability": 0.0137',
        ),
      ),
    ],
    [
      'a bracket without a probability',
      withAlerts(alerts.replace(', "probability": 0.33828893378760094', '')),
    ],
    [
      'alerts without the economic estimate',
      withAlerts(JSON.stringify({ fatality: JSON.parse(alerts).fatality })),
    ],
    [
      'exposures without population_exposure',
      { ...pagerText('us6000u18k'), exposures: JSON.stringify({ economic_exposure: {} }) },
    ],
    ['non-JSON comments', { ...pagerText('us6000u18k'), comments: '{"impact1":' }],
  ])('rejects %s', (_label, files) => {
    expect(() => projectPagerEstimates(files)).toThrow();
  });
});

describe('UsgsService.getEvent — include requests', () => {
  it('makes one upstream request when nothing is included', async () => {
    const { urls } = stubUsgsEvent('ci38457511');
    const result = await lookup('ci38457511', []);
    expect(urls).toHaveLength(1);
    expect(Object.keys(result)).toEqual(['event', 'detail']);
  });

  it('fetches the phase-data QuakeML once for magnitudes and arrivals together', async () => {
    const { urls } = stubUsgsEvent('us6000m0yg', { 'phase-data': 'us6000m0yg.phase-data.xml' });
    const result = await lookup('us6000m0yg', ['arrivals', 'magnitudes', 'arrivals']);
    expect(urls).toEqual([
      'https://earthquake.usgs.gov/fdsnws/event/1/query?eventid=us6000m0yg&format=geojson',
      'https://earthquake.usgs.gov/product/phase-data/us6000m0yg/us/1710020303040/quakeml.xml',
    ]);
    expect(result.magnitudes).toHaveLength(1);
    expect(result.arrivals).toHaveLength(5);
    expect(result.unavailable_includes).toBeUndefined();
    expect(Object.keys(result)).toEqual(['event', 'detail', 'magnitudes', 'arrivals']);
  });

  it('reports a group whose product is absent as not_published, without a request', async () => {
    const { urls } = stubUsgsEvent('us6000m0yg', { 'phase-data': 'us6000m0yg.phase-data.xml' });
    const result = await lookup('us6000m0yg', ['aftershock_forecast', 'magnitudes']);
    expect(urls).toHaveLength(2);
    expect(urls.some((u) => u.includes('/oaf/'))).toBe(false);
    expect(result.magnitudes).toHaveLength(1);
    expect(result).not.toHaveProperty('aftershock_forecast');
    expect(result.unavailable_includes).toEqual([
      { group: 'aftershock_forecast', reason: 'not_published' },
    ]);
  });

  it('reports every group not_published on an event with no products', async () => {
    const detail = JSON.parse(fixture('us6000m0yg.detail.json'));
    delete detail.properties.products;
    const { urls } = stubUsgsEvent('us6000m0yg', {}, () => Response.json(detail));
    const result = await lookup('us6000m0yg', [...EVENT_INCLUDE_GROUPS]);
    expect(urls).toHaveLength(1);
    expect(result.unavailable_includes).toEqual(
      EVENT_INCLUDE_GROUPS.map((group) => ({ group, reason: 'not_published' })),
    );
  });

  it('fetches the forecast with one extra request', async () => {
    const { urls } = stubUsgsEvent('us6000u18k', { oaf: 'us6000u18k.forecast.json' });
    const result = await lookup('us6000u18k', ['aftershock_forecast']);
    expect(urls).toEqual([
      'https://earthquake.usgs.gov/fdsnws/event/1/query?eventid=us6000u18k&format=geojson',
      'https://earthquake.usgs.gov/product/oaf/us6000u18k/us/1793030666272/forecast.json',
    ]);
    expect(result.aftershock_forecast?.windows).toHaveLength(4);
    expect(result.aftershock_forecast?.created).toBe('2026-10-26T15:54:39.480Z');
    expect(result).not.toHaveProperty('aftershock_forecasts');
  });

  it('starts every independent product download concurrently', async () => {
    const pending: Array<() => void> = [];
    const held = (name: string) => (): Promise<Response> =>
      new Promise((resolve) => pending.push(() => resolve(new Response(fixture(name)))));
    const { urls } = stubUsgsEvent(
      'us6000u18k',
      {
        // Another event's phase-data capture stands in for this event's file.
        'phase-data': held('ci38457511.phase-data.xml'),
        oaf: held('us6000u18k.forecast.json'),
        losspager: {
          'json/alerts.json': held('us6000u18k.pager.alerts.json'),
          'json/exposures.json': held('us6000u18k.pager.exposures.json'),
          'json/comments.json': held('us6000u18k.pager.comments.json'),
          'json/cities.json': held('us6000u18k.pager.cities.json'),
        },
        'shake-alert': held('nn00914068.shake-alert.json'),
        dyfi: { 'cdi_zip.txt': held('us6000u18k.cdi_zip.txt') },
      },
      () => {
        const detail = JSON.parse(fixture('us6000u18k.detail.json'));
        const products = detail.properties.products;
        products.losspager[0].contents['json/cities.json'] = { url: pagerUrl('json/cities.json') };
        products['shake-alert'] = [
          {
            contents: {
              'summary.json': {
                url: 'https://earthquake.usgs.gov/product/shake-alert/ew1776130160/ew/1776130485682/summary.json',
              },
            },
          },
        ];
        return Response.json(detail);
      },
    );
    const promise = lookup('us6000u18k', [...EVENT_INCLUDE_GROUPS]);
    await vi.waitFor(() => expect(pending).toHaveLength(8));
    // Every product request is in flight before any has answered.
    expect(urls).toHaveLength(9);
    for (const release of pending) release();
    const result = await promise;
    // moment_tensors reads the detail response, so it resolves beside origins.
    expect(Object.keys(result)).toEqual([
      'event',
      'detail',
      'origins',
      'moment_tensors',
      'magnitudes',
      'arrivals',
      'aftershock_forecast',
      'pager',
      'dyfi_places',
      'city_shaking',
      'shake_alert',
      'unavailable_includes',
    ]);
    // The trimmed capture's general-text product keeps no inline text.
    expect(result.unavailable_includes).toEqual([{ group: 'summary', reason: 'not_published' }]);
  });
});

describe('UsgsService.getEvent — the summary group (issue #109)', () => {
  it('returns every general-text product from the detail response, with no extra request', async () => {
    const { urls } = stubUsgsEvent('us1000778i');
    const result = await lookup('us1000778i', ['summary']);
    expect(urls).toHaveLength(1);
    expect(Object.keys(result)).toEqual(['event', 'detail', 'summary']);
    expect(result.summary).toHaveLength(2);
    expect(result.summary?.[0]).toEqual({
      text: 'View before and after satellite photos of Waiapapa Bay (https://earthquake.usgs.gov/product/general-text/us1000778i-1479838099163/admin/1555365336454/WaiapapaBay-Comparison-lg.jpg) showing fault scarp and uplift.',
      version_updated: '2019-04-15T21:55:36.454Z',
      review_status: 'Reviewed',
    });
    expect(result.summary?.[1]?.text).toMatch(/^Tectonic Summary\n\nThe November 13, 2016 M 7\.8 /);
  });

  it.each([
    ['an event without a general-text product', 'us6000m0yg'],
    ['a general-text product whose text is not inline', 'us6000u18k'],
  ])('is not_published, with no extra request, on %s', async (_label, eventId) => {
    const { urls } = stubUsgsEvent(eventId);
    const result = await lookup(eventId, ['summary']);
    expect(urls).toHaveLength(1);
    expect(result).not.toHaveProperty('summary');
    expect(result.unavailable_includes).toEqual([{ group: 'summary', reason: 'not_published' }]);
  });
});

describe('UsgsService.getEvent — the pager group', () => {
  it('reads the three json/ files with three extra requests', async () => {
    const { urls } = stubUsgsEvent('us6000u18k', { losspager: pagerFiles('us6000u18k') });
    const result = await lookup('us6000u18k', ['pager']);
    expect(urls[0]).toBe(
      'https://earthquake.usgs.gov/fdsnws/event/1/query?eventid=us6000u18k&format=geojson',
    );
    // The root-level copies and pager.xml the product also lists are never requested.
    expect(urls.slice(1).sort()).toEqual([
      pagerUrl('json/alerts.json'),
      pagerUrl('json/comments.json'),
      pagerUrl('json/exposures.json'),
    ]);
    expect(Object.keys(result)).toEqual(['event', 'detail', 'pager']);
    expect(result.pager?.fatality.bins).toHaveLength(7);
    expect(result.pager?.economic.bins).toHaveLength(7);
    expect(result.pager?.exposure.population).toHaveLength(10);
    expect(result.pager?.exposure.countries).toHaveLength(4);
    expect(result.pager?.impact).toHaveLength(2);
    // detail.losspager is unchanged by the group.
    expect(result.detail?.losspager).toEqual({
      alert_level: 'orange',
      review_status: 'automatic',
      version_updated: '2026-11-03T16:39:48.986Z',
      report_url: pagerUrl('onepager.pdf'),
    });
  });

  it('makes no comments request, and leaves impact absent, when the product lists none', async () => {
    const { urls } = stubUsgsEvent(
      'us6000u18k',
      { losspager: pagerFiles('us6000u18k') },
      u18kWithPagerContents((contents) => delete contents['json/comments.json']),
    );
    const result = await lookup('us6000u18k', ['pager']);
    expect(urls.slice(1).sort()).toEqual([
      pagerUrl('json/alerts.json'),
      pagerUrl('json/exposures.json'),
    ]);
    expect(result.pager).not.toHaveProperty('impact');
    expect(result.pager).not.toHaveProperty('context');
    expect(result.pager?.exposure.countries).toHaveLength(4);
  });

  it('is not_published, with no request, on an event without a losspager product', async () => {
    const { urls } = stubUsgsEvent('us7000tumt', { losspager: pagerFiles('us6000u18k') });
    const result = await lookup('us7000tumt', ['pager']);
    expect(urls).toHaveLength(1);
    expect(result).not.toHaveProperty('pager');
    expect(result.unavailable_includes).toEqual([{ group: 'pager', reason: 'not_published' }]);
  });

  it('is not_published, with no request, on a product that predates the JSON files', async () => {
    const { urls } = stubUsgsEvent('us10003re5', { losspager: pagerFiles('us6000u18k') });
    const result = await lookup('us10003re5', ['pager']);
    expect(urls).toHaveLength(1);
    expect(result.unavailable_includes).toEqual([{ group: 'pager', reason: 'not_published' }]);
    // The product still carries its alert, version timestamp, and report into detail.
    expect(result.detail?.losspager).toEqual({
      alert_level: 'orange',
      version_updated: '2016-01-22T02:17:50.423Z',
      report_url:
        'https://earthquake.usgs.gov/product/losspager/us10003re5/us/1453429070423/onepager.pdf',
    });
  });

  it.each(['json/alerts.json', 'json/exposures.json'])(
    'is not_published, with no request, when the product lists no %s',
    async (missing) => {
      const { urls } = stubUsgsEvent(
        'us6000u18k',
        { losspager: pagerFiles('us6000u18k') },
        u18kWithPagerContents((contents) => delete contents[missing]),
      );
      const result = await lookup('us6000u18k', ['pager']);
      expect(urls).toHaveLength(1);
      expect(result.unavailable_includes).toEqual([{ group: 'pager', reason: 'not_published' }]);
    },
  );
});

describe('UsgsService.getEvent — a failed product degrades only its groups', () => {
  it.each([
    ['404', () => new Response('missing', { status: 404 })],
    ['HTML', () => new Response('<!DOCTYPE html><html>busy</html>', { status: 200 })],
    ['unparseable body', () => new Response('{"truncated":', { status: 200 })],
  ])('lists the phase-data groups as fetch_failed on a %s', async (_label, respond) => {
    vi.useFakeTimers();
    const { urls } = stubUsgsEvent('ci38457511', {
      'phase-data': respond,
      oaf: 'us6000u18k.forecast.json',
    });
    const promise = lookup('ci38457511', [...EVENT_INCLUDE_GROUPS]);
    await vi.runAllTimersAsync();
    const result = await promise;
    expect(result.event.id).toBe('ci38457511');
    expect(result.detail?.origin?.depth_type).toBe('operator assigned');
    expect(result.origins).toHaveLength(5);
    expect(result.aftershock_forecast?.windows).toHaveLength(4);
    expect(result).not.toHaveProperty('magnitudes');
    expect(result).not.toHaveProperty('arrivals');
    // The trimmed Ridgecrest capture carries no moment-tensor, losspager, dyfi, or general-text product.
    expect(result.unavailable_includes).toEqual([
      { group: 'magnitudes', reason: 'fetch_failed' },
      { group: 'moment_tensors', reason: 'not_published' },
      { group: 'arrivals', reason: 'fetch_failed' },
      { group: 'pager', reason: 'not_published' },
      { group: 'dyfi_places', reason: 'not_published' },
      { group: 'summary', reason: 'not_published' },
      { group: 'city_shaking', reason: 'not_published' },
      { group: 'shake_alert', reason: 'not_published' },
    ]);
    expect(urls.filter((u) => u.includes('/oaf/'))).toHaveLength(1);
  });

  const pagerFailing = (file: string, respond: () => Response) => ({
    ...pagerFiles('us6000u18k'),
    [file]: respond,
  });

  it.each([
    [
      'a 404 alerts file',
      pagerFailing('json/alerts.json', () => new Response('', { status: 404 })),
    ],
    [
      'an HTML exposures file',
      pagerFailing('json/exposures.json', () => new Response('<!DOCTYPE html><html>busy</html>')),
    ],
    [
      'an unparseable comments file',
      pagerFailing('json/comments.json', () => new Response('{"impact1":')),
    ],
    [
      'a 403 alerts file',
      pagerFailing('json/alerts.json', () => new Response('', { status: 403 })),
    ],
    [
      'a 429 exposures file',
      pagerFailing('json/exposures.json', () => new Response('', { status: 429 })),
    ],
    [
      'a 500 comments file',
      pagerFailing('json/comments.json', () => new Response('', { status: 500 })),
    ],
    [
      'a 503 alerts file',
      pagerFailing('json/alerts.json', () => new Response('', { status: 503 })),
    ],
    [
      'an exposures body dropped mid-stream',
      pagerFailing(
        'json/exposures.json',
        () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('{"population_exposure":'));
                controller.error(new TypeError('terminated'));
              },
            }),
          ),
      ),
    ],
    [
      'an alerts file missing a bracket probability',
      pagerFailing(
        'json/alerts.json',
        () =>
          new Response(
            fixture('us6000u18k.pager.alerts.json').replace(
              ', "probability": 0.33828893378760094',
              '',
            ),
          ),
      ),
    ],
  ])('lists pager as fetch_failed on %s, returning the rest', async (_label, losspager) => {
    vi.useFakeTimers();
    const { urls } = stubUsgsEvent('us6000u18k', {
      oaf: 'us6000u18k.forecast.json',
      losspager,
    });
    const promise = lookup('us6000u18k', ['aftershock_forecast', 'pager']);
    await vi.runAllTimersAsync();
    const result = await promise;
    expect(result.event.id).toBe('us6000u18k');
    expect(result.detail?.losspager?.alert_level).toBe('orange');
    expect(result.aftershock_forecast?.windows).toHaveLength(4);
    expect(result).not.toHaveProperty('pager');
    expect(result.unavailable_includes).toEqual([{ group: 'pager', reason: 'fetch_failed' }]);
    // Every file was requested; the failing one alone fails the group.
    for (const file of ['json/alerts.json', 'json/exposures.json', 'json/comments.json']) {
      expect(urls).toContain(pagerUrl(file));
    }
  });

  it('holds the group until every PAGER download settles, leaving none running', async () => {
    let alertsAnswered = false;
    let releaseExposures: (() => void) | undefined;
    stubUsgsEvent('us6000u18k', {
      losspager: {
        ...pagerFiles('us6000u18k'),
        'json/alerts.json': () => {
          alertsAnswered = true;
          return new Response('', { status: 404 });
        },
        'json/exposures.json': () =>
          new Promise((resolve) => {
            releaseExposures = () =>
              resolve(new Response(fixture('us6000u18k.pager.exposures.json')));
          }),
      },
    });
    let settled = false;
    const promise = lookup('us6000u18k', ['pager']).finally(() => {
      settled = true;
    });
    await vi.waitFor(() => expect(alertsAnswered && releaseExposures !== undefined).toBe(true));
    // Let the failed alerts download run its course; the lookup still waits on exposures.
    for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    releaseExposures?.();
    expect((await promise).unavailable_includes).toEqual([
      { group: 'pager', reason: 'fetch_failed' },
    ]);
  });

  it('retries a 5xx product request before giving up on it', async () => {
    vi.useFakeTimers();
    const { urls } = stubUsgsEvent('us6000u18k', {
      oaf: () => new Response('unavailable', { status: 503 }),
    });
    const promise = lookup('us6000u18k', ['aftershock_forecast']);
    await vi.runAllTimersAsync();
    const result = await promise;
    expect(urls.filter((u) => u.includes('/oaf/'))).toHaveLength(4);
    expect(result.unavailable_includes).toEqual([
      { group: 'aftershock_forecast', reason: 'fetch_failed' },
    ]);
  });

  it('does not retry a forecast that fetched but failed its schema', async () => {
    const { urls } = stubUsgsEvent('us6000u18k', {
      oaf: () => Response.json({ advisoryTimeFrame: '1 Week' }),
    });
    const result = await lookup('us6000u18k', ['aftershock_forecast']);
    expect(urls.filter((u) => u.includes('/oaf/'))).toHaveLength(1);
    expect(result.unavailable_includes).toEqual([
      { group: 'aftershock_forecast', reason: 'fetch_failed' },
    ]);
  });

  it('degrades only arrivals when the preferred origin is missing from the document', async () => {
    const xml = fixture('us6000m0yg.phase-data.xml').replace(
      /<preferredOriginID>[^<]*<\/preferredOriginID>/,
      '',
    );
    stubUsgsEvent('us6000m0yg', { 'phase-data': () => new Response(xml) });
    const result = await lookup('us6000m0yg', ['magnitudes', 'arrivals']);
    expect(result.magnitudes).toHaveLength(1);
    expect(result.unavailable_includes).toEqual([{ group: 'arrivals', reason: 'fetch_failed' }]);
  });

  it('does not fetch a content URL off the configured USGS origin', async () => {
    const detail = JSON.parse(fixture('us6000u18k.detail.json'));
    detail.properties.products.oaf[0].contents['forecast.json'].url =
      'https://attacker.example/forecast.json';
    const { urls } = stubUsgsEvent('us6000u18k', {}, () => Response.json(detail));
    const result = await lookup('us6000u18k', ['aftershock_forecast']);
    expect(urls).toHaveLength(1);
    expect(result.unavailable_includes).toEqual([
      { group: 'aftershock_forecast', reason: 'fetch_failed' },
    ]);
  });

  it('does not follow a USGS content URL that redirects off the configured origin', async () => {
    const offOrigin = 'https://attacker.example/product/oaf/us6000u18k/us/1/forecast.json';
    // Platform fetch semantics: unless the request asks for `redirect: 'manual'`, the
    // 302 is followed and the off-origin target answers with a forecast.
    const { urls } = stubUsgsEvent('us6000u18k', {
      oaf: (url, init) => {
        if (url.origin !== 'https://earthquake.usgs.gov') {
          return new Response(fixture('us6000u18k.forecast.json'));
        }
        return init?.redirect === 'manual'
          ? new Response(null, { status: 302, headers: { location: offOrigin } })
          : fetch(offOrigin, init);
      },
    });
    const result = await lookup('us6000u18k', ['aftershock_forecast']);
    expect(urls.some((u) => new URL(u).origin === 'https://attacker.example')).toBe(false);
    // A 3xx is not retried: one product request, then the group degrades.
    expect(urls.filter((u) => u.includes('/oaf/'))).toHaveLength(1);
    expect(result).not.toHaveProperty('aftershock_forecast');
    expect(result.unavailable_includes).toEqual([
      { group: 'aftershock_forecast', reason: 'fetch_failed' },
    ]);
  });
});

describe('UsgsService.getEvent — one deadline and cancellation', () => {
  const forecastEvent = 'us6000u18k';
  const histories = [6000, 1000, 4000, 2000, 5000, 3000, 7000];
  const historyBody = () => {
    const event = JSON.parse(fixture(`${forecastEvent}.detail.json`));
    event.properties.products.oaf = histories.map((version) => oafRevision(version));
    return Response.json(event);
  };

  it.each(['first', 'all'] as const)(
    'reports an unavailable %s forecast when history contradicts the preferred event',
    async (forecastVersion) => {
      const event = JSON.parse(fixture(`${forecastEvent}.detail.json`));
      delete event.properties.products.oaf;
      const { urls } = stubUsgsEvent(forecastEvent, {}, undefined, () => Response.json(event));
      const result = await service().getEvent(
        forecastEvent,
        createMockContext(),
        ['aftershock_forecast', 'origins'],
        'latest',
        forecastVersion,
      );
      expect(result.event.id).toBe(forecastEvent);
      expect(result.origins?.length).toBeGreaterThan(0);
      expect(result.unavailable_includes).toEqual([
        { group: 'aftershock_forecast', reason: 'fetch_failed' },
      ]);
      expect(urls).toHaveLength(2);
    },
  );

  it('limits in-flight body reads to four and leaves every unfinished revision in the history', async () => {
    vi.useFakeTimers();
    const bytes = new TextEncoder().encode(fixture(`${forecastEvent}.forecast.json`));
    const openBodies = new Map<number, ReadableStreamDefaultController<Uint8Array>>();
    const interrupted: number[] = [];
    const { urls } = stubUsgsEvent(
      forecastEvent,
      {
        oaf: (url, init) => {
          const version = Number(url.pathname.split('/')[5]);
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(bytes.subarray(0, 1));
                openBodies.set(version, controller);
                init?.signal?.addEventListener(
                  'abort',
                  () => {
                    if (!openBodies.delete(version)) return;
                    interrupted.push(version);
                    controller.error(init.signal?.reason);
                  },
                  { once: true },
                );
              },
            }),
          );
        },
      },
      undefined,
      (_url, init) => delayedResponse(45_000, historyBody, init),
    );
    const promise = service(49_000).getEvent(
      forecastEvent,
      createMockContext(),
      ['aftershock_forecast'],
      'latest',
      'all',
    );
    await vi.advanceTimersByTimeAsync(45_000);
    expect([...openBodies.keys()]).toEqual([1000, 2000, 3000, 4000]);
    const first = openBodies.get(1000)!;
    openBodies.delete(1000);
    first.enqueue(bytes.subarray(1));
    first.close();
    await vi.advanceTimersByTimeAsync(0);
    expect([...openBodies.keys()]).toEqual([2000, 3000, 4000, 5000]);
    await vi.advanceTimersByTimeAsync(5_000);
    const result = await promise;
    expect(interrupted.sort()).toEqual([2000, 3000, 4000, 5000]);
    expect(urls.filter((url) => url.includes('/product/oaf/'))).toHaveLength(5);
    expect(result.aftershock_forecasts).toEqual([
      expect.objectContaining({
        version_updated: '1970-01-01T00:00:01.000Z',
        created: '2026-10-26T15:54:39.480Z',
      }),
      ...[2, 3, 4, 5, 6, 7].map((second) => ({
        version_updated: `1970-01-01T00:00:0${second}.000Z`,
        reason: 'fetch_failed',
      })),
    ]);
    expect(result.unavailable_includes).toBeUndefined();
  });

  it('cancels all active forecast downloads without opening queued revisions', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const { urls } = stubUsgsEvent(forecastEvent, { oaf: hang }, undefined, historyBody);
    const pending = service().getEvent(
      forecastEvent,
      createMockContext({ signal: controller.signal }),
      ['aftershock_forecast'],
      'latest',
      'all',
    );
    const rejected = expect(pending).rejects.toThrow(/abort|cancel/i);
    await vi.advanceTimersByTimeAsync(0);
    expect(urls.filter((url) => url.includes('/product/oaf/'))).toHaveLength(4);
    controller.abort();
    await rejected;
    expect(urls.filter((url) => url.includes('/product/oaf/'))).toHaveLength(4);
  });

  it('bounds the event request and the product requests with one 50 s deadline', async () => {
    vi.useFakeTimers();
    const started = Date.now();
    // The event answers at 45 s; the forecast request then hangs. A per-request
    // deadline would let it run past 90 s — the shared one ends it at 50 s.
    const { urls } = stubUsgsEvent(
      'us6000u18k',
      { oaf: hang },
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve(new Response(fixture('us6000u18k.detail.json'))), 45_000),
        ),
    );
    const promise = service(45_000).getEvent('us6000u18k', createMockContext() as Context, [
      'aftershock_forecast',
    ]);
    await vi.runAllTimersAsync();
    const result = await promise;
    expect(Date.now() - started).toBeLessThanOrEqual(50_000);
    expect(Date.now() - started).toBeGreaterThanOrEqual(45_000);
    expect(urls.filter((u) => u.includes('/oaf/')).length).toBeGreaterThanOrEqual(1);
    expect(result.event.id).toBe('us6000u18k');
    expect(result.unavailable_includes).toEqual([
      { group: 'aftershock_forecast', reason: 'fetch_failed' },
    ]);
  });

  it('bounds a default lookup that keeps timing out by the same deadline', async () => {
    vi.useFakeTimers();
    const started = Date.now();
    stubUsgsEvent('us6000u18k', {}, hang);
    const promise = service(45_000)
      .getEvent('us6000u18k', createMockContext() as Context)
      .catch((err: unknown) => err);
    await vi.runAllTimersAsync();
    expect(await promise).toMatchObject({ code: JsonRpcErrorCode.Timeout });
    expect(Date.now() - started).toBeLessThanOrEqual(50_000);
  });

  it('propagates cancellation during a product request instead of degrading the group', async () => {
    const controller = new AbortController();
    const { urls } = stubUsgsEvent('us6000u18k', {
      oaf: (url, init) => {
        controller.abort();
        return hang(url, init);
      },
    });
    const pending = service().getEvent(
      'us6000u18k',
      createMockContext({ signal: controller.signal }) as Context,
      ['aftershock_forecast'],
    );
    await expect(pending).rejects.toThrow(/abort|cancel/i);
    expect(urls.filter((u) => u.includes('/oaf/'))).toHaveLength(1);
  });

  it('propagates cancellation during a PAGER download instead of degrading the group', async () => {
    const controller = new AbortController();
    const { urls } = stubUsgsEvent('us6000u18k', {
      losspager: {
        ...pagerFiles('us6000u18k'),
        'json/exposures.json': (url, init) => {
          controller.abort();
          return hang(url, init);
        },
      },
    });
    const pending = service().getEvent(
      'us6000u18k',
      createMockContext({ signal: controller.signal }) as Context,
      ['pager'],
    );
    await expect(pending).rejects.toThrow(/abort|cancel/i);
    expect(urls.filter((u) => u.includes('/losspager/'))).toHaveLength(3);
  });

  it('bounds a hung PAGER download by the same deadline', async () => {
    vi.useFakeTimers();
    const started = Date.now();
    stubUsgsEvent(
      'us6000u18k',
      { losspager: { ...pagerFiles('us6000u18k'), 'json/alerts.json': hang } },
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve(new Response(fixture('us6000u18k.detail.json'))), 45_000),
        ),
    );
    const promise = service(45_000).getEvent('us6000u18k', createMockContext() as Context, [
      'pager',
    ]);
    await vi.runAllTimersAsync();
    const result = await promise;
    expect(Date.now() - started).toBeLessThanOrEqual(50_000);
    expect(result.event.id).toBe('us6000u18k');
    expect(result.unavailable_includes).toEqual([{ group: 'pager', reason: 'fetch_failed' }]);
  });
});

describe('UsgsService.getEvent — the dyfi_places group (issue #84)', () => {
  const dyfiUrl =
    'https://earthquake.usgs.gov/product/dyfi/us6000u18k/us/1793155236371/cdi_zip.txt';

  it('fetches cdi_zip.txt with one extra request and projects international and US/PR rows', async () => {
    const { urls } = stubUsgsEvent('us6000u18k', {
      dyfi: { 'cdi_zip.txt': 'us6000u18k.cdi_zip.txt' },
    });
    const result = await lookup('us6000u18k', ['dyfi_places']);
    expect(urls).toEqual([
      'https://earthquake.usgs.gov/fdsnws/event/1/query?eventid=us6000u18k&format=geojson',
      dyfiUrl,
    ]);
    expect(result.unavailable_includes).toBeUndefined();
    expect(result.dyfi_places?.place_count).toBe(7);
    expect(result.dyfi_places?.places[0]?.place).toBe('Macaracas, Los Santos, Panama');
    expect(result.dyfi_places?.places[5]?.place).toBe('San Juan, PR 00926');
  });

  it('is not_published, with no extra request, when dyfi product or cdi_zip.txt is absent', async () => {
    const { urls: noDyfiUrls } = stubUsgsEvent('us7000tumt');
    const noDyfi = await lookup('us7000tumt', ['dyfi_places']);
    expect(noDyfiUrls).toHaveLength(1);
    expect(noDyfi).not.toHaveProperty('dyfi_places');
    expect(noDyfi.unavailable_includes).toEqual([
      { group: 'dyfi_places', reason: 'not_published' },
    ]);

    const detail = JSON.parse(fixture('us6000u18k.detail.json'));
    delete detail.properties.products.dyfi[0].contents['cdi_zip.txt'];
    const { urls: noFileUrls } = stubUsgsEvent('us6000u18k', {}, () => Response.json(detail));
    const noFile = await lookup('us6000u18k', ['dyfi_places']);
    expect(noFileUrls).toHaveLength(1);
    expect(noFile).not.toHaveProperty('dyfi_places');
    expect(noFile.unavailable_includes).toEqual([
      { group: 'dyfi_places', reason: 'not_published' },
    ]);
  });

  it.each([
    ['HTTP 404', () => new Response('missing', { status: 404 }), 1],
    ['HTML body', () => new Response('<!DOCTYPE html><html>busy</html>', { status: 200 }), 4],
    [
      'malformed row',
      () => new Response('# Columns: h\n"93555",not-a-number,1,10,35,-117,0,0.1,"A","CA"\n'),
      1,
    ],
    [
      'unclosed quote',
      () => new Response('# Columns: h\n"unclosed,5.0,1,10,35,-117,0,0.1,"A","CA"\n'),
      1,
    ],
  ])('degrades only dyfi_places to fetch_failed on %s', async (_label, respond, expectedCalls) => {
    vi.useFakeTimers();
    const { urls } = stubUsgsEvent('us6000u18k', {
      dyfi: { 'cdi_zip.txt': respond },
      oaf: 'us6000u18k.forecast.json',
    });
    const promise = lookup('us6000u18k', ['aftershock_forecast', 'dyfi_places']);
    await vi.runAllTimersAsync();
    const result = await promise;
    expect(urls.filter((u) => u.includes('/dyfi/'))).toHaveLength(expectedCalls);
    expect(result.event.id).toBe('us6000u18k');
    expect(result.aftershock_forecast?.windows).toHaveLength(4);
    expect(result).not.toHaveProperty('dyfi_places');
    expect(result.unavailable_includes).toEqual([{ group: 'dyfi_places', reason: 'fetch_failed' }]);
  });

  it('rejects off-origin and redirecting cdi_zip.txt URLs as fetch_failed', async () => {
    const detail = JSON.parse(fixture('us6000u18k.detail.json'));
    detail.properties.products.dyfi[0].contents['cdi_zip.txt'].url =
      'https://attacker.example/cdi_zip.txt';
    const { urls: offOriginUrls } = stubUsgsEvent('us6000u18k', {}, () => Response.json(detail));
    const offOrigin = await lookup('us6000u18k', ['dyfi_places']);
    expect(offOriginUrls).toHaveLength(1);
    expect(offOrigin.unavailable_includes).toEqual([
      { group: 'dyfi_places', reason: 'fetch_failed' },
    ]);

    const redirectTarget = 'https://attacker.example/product/dyfi/us6000u18k/us/1/cdi_zip.txt';
    const { urls: redirectUrls } = stubUsgsEvent('us6000u18k', {
      dyfi: {
        'cdi_zip.txt': (url, init) => {
          if (url.origin !== 'https://earthquake.usgs.gov') {
            return new Response(fixture('us6000u18k.cdi_zip.txt'));
          }
          return init?.redirect === 'manual'
            ? new Response(null, { status: 302, headers: { location: redirectTarget } })
            : fetch(redirectTarget, init);
        },
      },
    });
    const redirected = await lookup('us6000u18k', ['dyfi_places']);
    expect(redirectUrls.some((u) => new URL(u).origin === 'https://attacker.example')).toBe(false);
    expect(redirected.unavailable_includes).toEqual([
      { group: 'dyfi_places', reason: 'fetch_failed' },
    ]);
  });

  it('propagates cancellation during cdi_zip.txt download instead of degrading', async () => {
    const controller = new AbortController();
    stubUsgsEvent('us6000u18k', {
      dyfi: {
        'cdi_zip.txt': (url, init) => {
          controller.abort();
          return hang(url, init);
        },
      },
    });
    const pending = service().getEvent(
      'us6000u18k',
      createMockContext({ signal: controller.signal }) as Context,
      ['dyfi_places'],
    );
    await expect(pending).rejects.toThrow(/abort|cancel/i);
  });
});

describe('UsgsService.getEvent — PAGER version history and version_updated (issue #86)', () => {
  /** Build a default detail capture for us6000tjl2 containing only the latest losspager[0]. */
  const tjl2DefaultDetail = () => {
    const sup = JSON.parse(fixture('us6000tjl2.superseded.json'));
    sup.properties.products.losspager = [sup.properties.products.losspager[0]];
    return Response.json(sup);
  };

  it('emits version_updated on detail.losspager and version_updated + alert_level on latest pager with no superseded request', async () => {
    const { urls } = stubUsgsEvent('us6000u18k', { losspager: pagerFiles('us6000u18k') });
    const result = await lookup('us6000u18k', ['pager']);
    expect(urls.some((u) => u.includes('includesuperseded=true'))).toBe(false);
    expect(result.detail?.losspager).toEqual({
      alert_level: 'orange',
      review_status: 'automatic',
      version_updated: '2026-11-03T16:39:48.986Z',
      report_url: pagerUrl('onepager.pdf'),
    });
    expect(result.pager).toMatchObject({
      version_updated: '2026-11-03T16:39:48.986Z',
      alert_level: 'orange',
    });
  });

  it('skips pending versions for pager_version="first" on us6000tjl2 while detail.losspager stays latest red', async () => {
    const { urls } = stubUsgsEvent(
      'us6000tjl2',
      {
        losspager: {
          'json/alerts.json': 'us6000tjl2.v7-first.alerts.json',
          'json/exposures.json': 'us6000tjl2.v7-first.exposures.json',
          'json/comments.json': () => Response.json({ impact1: 'Orange alert for Colombia.' }),
        },
      },
      tjl2DefaultDetail,
      'us6000tjl2.superseded.json',
    );
    const result = await service().getEvent(
      'us6000tjl2',
      createMockContext() as Context,
      ['pager'],
      'first',
    );

    expect(urls[0]).toBe(
      'https://earthquake.usgs.gov/fdsnws/event/1/query?eventid=us6000tjl2&format=geojson',
    );
    expect(urls[1]).toBe(
      'https://earthquake.usgs.gov/fdsnws/event/1/query?eventid=us6000tjl2&format=geojson&includesuperseded=true',
    );
    expect(urls.slice(2).every((u) => u.includes('/1786368203447/json/'))).toBe(true);
    expect(result.detail?.losspager).toEqual({
      alert_level: 'red',
      version_updated: '2026-09-07T22:58:35.886Z',
      report_url:
        'https://earthquake.usgs.gov/product/losspager/us6000tjl2/us/1788821915886/onepager.pdf',
    });
    expect(result.pager).toMatchObject({
      version_updated: '2026-08-10T13:23:23.447Z',
      alert_level: 'orange',
      fatality: { level: 'orange' },
      economic: { level: 'orange' },
    });
    expect(result).not.toHaveProperty('pager_versions');
  });

  it('returns pager_versions oldest-first for pager_version="all", excludes DELETE, and makes no PAGER JSON downloads', async () => {
    const sup = JSON.parse(fixture('us6000tjl2.superseded.json'));
    // Add a DELETE entry and verify chronological sort even when USGS orders by preferredWeight DESC.
    sup.properties.products.losspager = [
      {
        updateTime: 1562429005114,
        status: 'UPDATE',
        preferredWeight: 53,
        properties: { alertlevel: 'yellow' },
        contents: {},
      },
      {
        updateTime: 1562384214984,
        status: 'UPDATE',
        preferredWeight: 53,
        properties: { alertlevel: 'pending' },
        contents: {},
      },
      {
        updateTime: 1562384509487,
        status: 'UPDATE',
        preferredWeight: 8,
        properties: { alertlevel: 'red' },
        contents: {},
      },
      {
        updateTime: 1562384000000,
        status: 'DELETE',
        preferredWeight: 10,
        properties: { alertlevel: 'green' },
        contents: {},
      },
    ];
    const { urls } = stubUsgsEvent('us6000tjl2', {}, tjl2DefaultDetail, () => Response.json(sup));
    const result = await service().getEvent(
      'us6000tjl2',
      createMockContext() as Context,
      ['pager'],
      'all',
    );

    expect(urls).toEqual([
      'https://earthquake.usgs.gov/fdsnws/event/1/query?eventid=us6000tjl2&format=geojson',
      'https://earthquake.usgs.gov/fdsnws/event/1/query?eventid=us6000tjl2&format=geojson&includesuperseded=true',
    ]);
    expect(result).not.toHaveProperty('pager');
    expect(result.pager_versions).toEqual([
      { version_updated: '2019-07-06T03:36:54.984Z', alert_level: 'pending' },
      { version_updated: '2019-07-06T03:41:49.487Z', alert_level: 'red' },
      { version_updated: '2019-07-06T16:03:25.114Z', alert_level: 'yellow' },
    ]);
  });

  it('handles pre-2017 us10003re5 asymmetry: all succeeds without JSON, first reports not_published without JSON', async () => {
    const sup = JSON.parse(fixture('us10003re5.detail.json'));
    sup.properties.products.losspager = [
      sup.properties.products.losspager[0],
      {
        updateTime: 1445853546143,
        status: 'UPDATE',
        properties: { alertlevel: 'orange' },
        contents: {
          'onepager.pdf': {
            url: 'https://earthquake.usgs.gov/product/losspager/us10003re5/us/1445853546143/onepager.pdf',
          },
        },
      },
      {
        updateTime: 1445852431242,
        status: 'UPDATE',
        properties: { alertlevel: 'pending' },
        contents: {},
      },
    ];
    const { urls: allUrls } = stubUsgsEvent('us10003re5', {}, 'us10003re5.detail.json', () =>
      Response.json(sup),
    );
    const allRes = await service().getEvent(
      'us10003re5',
      createMockContext() as Context,
      ['pager'],
      'all',
    );
    expect(allUrls).toHaveLength(2);
    expect(allRes.pager_versions).toEqual([
      { version_updated: '2015-10-26T09:40:31.242Z', alert_level: 'pending' },
      { version_updated: '2015-10-26T09:59:06.143Z', alert_level: 'orange' },
      { version_updated: '2016-01-22T02:17:50.423Z', alert_level: 'orange' },
    ]);

    const { urls: firstUrls } = stubUsgsEvent('us10003re5', {}, 'us10003re5.detail.json', () =>
      Response.json(sup),
    );
    const firstRes = await service().getEvent(
      'us10003re5',
      createMockContext() as Context,
      ['pager'],
      'first',
    );
    expect(firstUrls).toHaveLength(2);
    expect(firstRes).not.toHaveProperty('pager');
    expect(firstRes.unavailable_includes).toEqual([{ group: 'pager', reason: 'not_published' }]);
  });

  it('reports not_published with zero superseded requests when event has no losspager', async () => {
    for (const pv of ['first', 'all'] as const) {
      const { urls } = stubUsgsEvent('us7000tumt');
      const result = await service().getEvent(
        'us7000tumt',
        createMockContext() as Context,
        ['pager'],
        pv,
      );
      expect(urls).toHaveLength(1);
      expect(result.unavailable_includes).toEqual([{ group: 'pager', reason: 'not_published' }]);
    }
  });

  it('reports not_published when all superseded versions are pending or DELETE', async () => {
    const pendingSup = JSON.parse(fixture('us6000tjl2.superseded.json'));
    pendingSup.properties.products.losspager = [
      {
        updateTime: 1786366664943,
        status: 'UPDATE',
        properties: { alertlevel: 'PENDING' },
        contents: {},
      },
    ];
    stubUsgsEvent('us6000tjl2', {}, tjl2DefaultDetail, () => Response.json(pendingSup));
    const pendingFirst = await service().getEvent(
      'us6000tjl2',
      createMockContext() as Context,
      ['pager'],
      'first',
    );
    expect(pendingFirst.unavailable_includes).toEqual([
      { group: 'pager', reason: 'not_published' },
    ]);

    const deletedSup = JSON.parse(fixture('us6000tjl2.superseded.json'));
    deletedSup.properties.products.losspager = [
      {
        updateTime: 1786366664943,
        status: 'DELETE',
        properties: { alertlevel: 'orange' },
        contents: {},
      },
    ];
    stubUsgsEvent('us6000tjl2', {}, tjl2DefaultDetail, () => Response.json(deletedSup));
    const deletedAll = await service().getEvent(
      'us6000tjl2',
      createMockContext() as Context,
      ['pager'],
      'all',
    );
    expect(deletedAll.unavailable_includes).toEqual([{ group: 'pager', reason: 'not_published' }]);
  });

  it('degrades only pager to fetch_failed on superseded fetch error and propagates cancellation', async () => {
    vi.useFakeTimers();
    stubUsgsEvent(
      'us6000u18k',
      { oaf: 'us6000u18k.forecast.json' },
      'us6000u18k.detail.json',
      () => new Response('down', { status: 503 }),
    );
    const failedPromise = service().getEvent(
      'us6000u18k',
      createMockContext() as Context,
      ['aftershock_forecast', 'pager'],
      'all',
    );
    await vi.runAllTimersAsync();
    const failed = await failedPromise;
    expect(failed.event.id).toBe('us6000u18k');
    expect(failed.aftershock_forecast?.windows).toHaveLength(4);
    expect(failed.unavailable_includes).toEqual([{ group: 'pager', reason: 'fetch_failed' }]);

    vi.useRealTimers();
    const controller = new AbortController();
    stubUsgsEvent('us6000u18k', {}, 'us6000u18k.detail.json', (url, init) => {
      controller.abort();
      return hang(url, init);
    });
    const cancelled = service().getEvent(
      'us6000u18k',
      createMockContext({ signal: controller.signal }) as Context,
      ['pager'],
      'first',
    );
    await expect(cancelled).rejects.toThrow(/abort|cancel/i);
  });
});

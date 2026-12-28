/**
 * @fileoverview Tests for the earthquake-event resource.
 * @module tests/resources/earthquake-event.resource.test
 */

import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { earthquakeEventResource } from '@/mcp-server/resources/definitions/earthquake-event.resource.js';
import type { EarthquakeDetailOutput, EarthquakeEventOutput } from '@/mcp-server/tools/schemas.js';
import * as usgsModule from '@/services/usgs/usgs-service.js';
import { pagerFiles, stubUsgsEvent } from '../helpers/usgs-fetch-stub.js';

const sampleEvent: EarthquakeEventOutput = {
  id: 'ci38457511',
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
  event_type: 'earthquake',
  event_url: 'https://earthquake.usgs.gov/earthquakes/eventpage/ci38457511',
  detail_url: 'https://earthquake.usgs.gov/fdsnws/event/1/query?eventid=ci38457511&format=geojson',
};

const sampleDetail: EarthquakeDetailOutput = {
  losspager: { alert_level: 'orange' },
  shakemap: { max_mmi: 8.3, max_pga: 1.2 },
  origin: { azimuthal_gap_deg: 25, num_stations_used: 120, review_status: 'reviewed' },
};

const sparseEvent: EarthquakeEventOutput = {
  id: 'nc12345678',
  title: 'M 1.2 - Northern California',
  magnitude: 1.2,
  magnitude_type: 'ml',
  time: '2026-05-23T01:00:00.000Z',
  updated: '2026-05-23T01:05:00.000Z',
  place: 'Northern California',
  latitude: 38.8,
  longitude: -122.8,
  depth_km: 3,
  felt: null,
  cdi: null,
  mmi: null,
  alert: null,
  tsunami: 0,
  significance: null,
  status: 'automatic',
};

describe('earthquakeEventResource', () => {
  let mockGetEvent: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockGetEvent = vi.fn();
    vi.spyOn(usgsModule, 'getUsgsService').mockReturnValue({
      getEvent: mockGetEvent,
    } as unknown as usgsModule.UsgsService);
  });

  it('returns full event data for a valid event ID', async () => {
    mockGetEvent.mockResolvedValue({ event: sampleEvent });

    const ctx = createMockContext({ errors: earthquakeEventResource.errors });
    const params = earthquakeEventResource.params!.parse({ event_id: 'ci38457511' });
    const result = await earthquakeEventResource.handler(params, ctx);

    expect(result.event.id).toBe('ci38457511');
    expect(result.event.magnitude).toBe(7.1);
    expect(result.event.alert).toBe('orange');
    expect(result.event.felt).toBe(18000);
    expect(mockGetEvent).toHaveBeenCalledWith('ci38457511', ctx);
  });

  it('carries the same product projection as the tool (issue #25)', async () => {
    mockGetEvent.mockResolvedValue({ event: sampleEvent, detail: sampleDetail });

    const ctx = createMockContext({ errors: earthquakeEventResource.errors });
    const params = earthquakeEventResource.params!.parse({ event_id: 'ci38457511' });
    const result = await earthquakeEventResource.handler(params, ctx);

    expect(result.detail).toEqual(sampleDetail);
  });

  it('omits detail for an event that carries no products', async () => {
    mockGetEvent.mockResolvedValue({ event: sparseEvent });

    const ctx = createMockContext({ errors: earthquakeEventResource.errors });
    const params = earthquakeEventResource.params!.parse({ event_id: 'nc12345678' });
    const result = await earthquakeEventResource.handler(params, ctx);

    expect(result).not.toHaveProperty('detail');
  });

  it('propagates not_found error from service', async () => {
    mockGetEvent.mockRejectedValue(
      new McpError(JsonRpcErrorCode.NotFound, 'No earthquake event found for ID "bad-id"', {
        eventId: 'bad-id',
      }),
    );

    const ctx = createMockContext({ errors: earthquakeEventResource.errors });
    const params = earthquakeEventResource.params!.parse({ event_id: 'bad-id' });

    await expect(earthquakeEventResource.handler(params, ctx)).rejects.toThrow();
  });

  it('returns sparse event without crashing', async () => {
    mockGetEvent.mockResolvedValue({ event: sparseEvent });

    const ctx = createMockContext({ errors: earthquakeEventResource.errors });
    const params = earthquakeEventResource.params!.parse({ event_id: 'nc12345678' });
    const result = await earthquakeEventResource.handler(params, ctx);

    expect(result.event.id).toBe('nc12345678');
    expect(result.event.felt).toBeNull();
    expect(result.event.alert).toBeNull();
    expect(result.event.significance).toBeNull();
  });

  it('propagates general service errors', async () => {
    mockGetEvent.mockRejectedValue(new Error('Network failure'));

    const ctx = createMockContext({ errors: earthquakeEventResource.errors });
    const params = earthquakeEventResource.params!.parse({ event_id: 'us6000sznj' });

    await expect(earthquakeEventResource.handler(params, ctx)).rejects.toThrow('Network failure');
  });
});

describe('earthquakeEventResource — notices and observed impact (issue #109)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('carries the notice and observed impact in detail, from the event lookup alone', async () => {
    vi.restoreAllMocks();
    usgsModule.initUsgsService(
      {} as AppConfig,
      {} as StorageService,
      'https://earthquake.usgs.gov',
      5000,
    );
    const { urls } = stubUsgsEvent('us6000t7zp', {}, 'us6000t7zp.text-products.detail.json');
    const params = earthquakeEventResource.params!.parse({ event_id: 'us6000t7zp' });
    const result = await earthquakeEventResource.handler(
      params,
      createMockContext({ errors: earthquakeEventResource.errors }),
    );

    expect(urls).toHaveLength(1);
    expect(result.detail?.notices).toEqual([
      expect.objectContaining({
        text: expect.stringContaining('The true location uncertainty is likely greater'),
        review_status: 'Reviewed',
      }),
    ]);
    expect(result.detail?.observed_impact?.text).toMatch(/^As of August 24, 2026, at least 6,500/);
    // The summary is an include group, which the resource never reads.
    expect(result).not.toHaveProperty('summary');
  });
});

describe('earthquakeEventResource — include groups stay off the resource (issue #41)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('reads only the event, with no product request, even when products are published', async () => {
    vi.restoreAllMocks();
    usgsModule.initUsgsService(
      {} as AppConfig,
      {} as StorageService,
      'https://earthquake.usgs.gov',
      5000,
    );
    // The Panama capture lists phase-data, forecast, and PAGER content files.
    const { urls } = stubUsgsEvent('us6000u18k', {
      'phase-data': 'ci38457511.phase-data.xml',
      oaf: 'us6000u18k.forecast.json',
      losspager: pagerFiles('us6000u18k'),
    });
    const params = earthquakeEventResource.params!.parse({ event_id: 'us6000u18k' });
    const result = await earthquakeEventResource.handler(
      params,
      createMockContext({ errors: earthquakeEventResource.errors }),
    );

    expect(urls).toHaveLength(1);
    expect(Object.keys(result as object)).toEqual(['event', 'detail']);
    expect(result.event).toMatchObject({
      azimuthal_gap_deg: 45,
      num_stations_used: 108,
      minimum_distance_deg: 1.82,
      standard_error_s: 0.84,
      product_types: [
        'dyfi',
        'event-sequence',
        'finite-fault',
        'general-text',
        'ground-failure',
        'internal-moment-tensor',
        'losspager',
        'moment-tensor',
        'oaf',
        'origin',
        'phase-data',
        'shakemap',
      ],
    });
    expect(result.detail?.losspager).toEqual({
      alert_level: 'orange',
      review_status: 'automatic',
      version_updated: '2026-11-03T16:39:48.986Z',
      report_url:
        'https://earthquake.usgs.gov/product/losspager/us6000u18k/us/1793723988986/onepager.pdf',
    });
    expect(result.detail?.sequence).toEqual({
      type: 'sequence',
      start: '2026-09-09T17:56:06.036Z',
      end: '2027-10-27T02:21:23.226Z',
      region: { latitude: 7.5532, longitude: -80.7496, radius_km: 381.6 },
      review_status: 'reviewed',
      version_updated: '2026-10-26T16:04:26.275Z',
    });
    expect(result.detail?.finite_fault).toMatchObject({
      max_slip_m: 11.0582,
      top_depth_km: 0.3756443470178592,
      magnitude: 7.658392978073394,
    });
    expect(result.detail?.ground_failure).toEqual({
      version_updated: '2026-10-17T02:18:00.720Z',
      shakemap_version: 11,
      rupture_warning: true,
      landslide_alert: 'orange',
      landslide: {
        aggregate_hazard: 56,
        hazard_alert: 'orange',
        hazard_1std: [52.88022258612495, 59.83431358786954],
        population: 200,
        population_alert: 'yellow',
        population_1std: [181.65789274669797, 225.895023246377],
      },
      liquefaction_alert: 'orange',
      liquefaction: {
        aggregate_hazard: 880,
        hazard_alert: 'orange',
        hazard_1std: [837.404877472123, 927.9112500600816],
        population: 49000,
        population_alert: 'orange',
        population_1std: [44984.44954486629, 53138.377109414636],
      },
    });
    expect(result.detail?.shakemap).toMatchObject({
      version: 11,
      version_updated: '2026-10-17T02:12:33.463Z',
      process_time: '2026-10-17T02:10:47.000Z',
      review_status: 'automatic',
    });
    expect(earthquakeEventResource.output!.parse(result)).toEqual(result);
  });
});

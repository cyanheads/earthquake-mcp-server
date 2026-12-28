/**
 * @fileoverview Tests for UsgsService — null-magnitude normalization and the
 * truncation-triggered totalCount count sub-call.
 * @module tests/services/usgs-service.test
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EarthquakeEventSchema, formatEvent } from '@/mcp-server/tools/schemas.js';
import { CALL_DEADLINE_MS } from '@/services/upstream-call.js';
import { shakeMapMaxima } from '@/services/usgs/shakemap-maxima.js';
import type { UsgsFeature } from '@/services/usgs/types.js';
import { UsgsService } from '@/services/usgs/usgs-service.js';
import { delayedResponse, fixture, hang, timedHang } from '../helpers/usgs-fetch-stub.js';

function makeService(): UsgsService {
  return new UsgsService(
    {} as AppConfig,
    {} as StorageService,
    'https://earthquake.usgs.gov',
    5000,
  );
}

function makeFeature(id: string, mag: number | null): UsgsFeature {
  return {
    type: 'Feature',
    id,
    geometry: { type: 'Point', coordinates: [-178.5, 52.0, 33] },
    properties: {
      mag,
      magType: mag === null ? 'unknown' : 'mb',
      place: '234 km SE of Attu Station, Alaska',
      time: 1748736000000,
      updated: 1748736600000,
      status: 'reviewed',
      tsunami: 0,
      title: `M ${mag ?? '?'} - 234 km SE of Attu Station, Alaska`,
    },
  };
}

function geojsonResponse(features: UsgsFeature[]): Response {
  return new Response(
    JSON.stringify({
      type: 'FeatureCollection',
      features,
      metadata: {
        generated: 1748736000000,
        url: 'https://earthquake.usgs.gov/fdsnws/event/1/query',
        title: 'USGS Earthquakes',
        status: 200,
        api: '1.14.1',
        count: features.length,
      },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('UsgsService.getEvent — identity and producer controls', () => {
  it.each(['official20110311054624120_30', 'usc0001xgp', 'USC0001XGP'])(
    'accepts the historical canonical ID or upstream alias %s',
    async (id) => {
      const feature = makeFeature('official20110311054624120_30', 9.1);
      feature.properties.ids = ',official20110311054624120_30,usc0001xgp,';
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(feature)));
      const result = await makeService().getEvent(id, createMockContext());
      expect(result.event.id).toBe('official20110311054624120_30');
    },
  );

  it.each(['4.0.2+709.gaf337e0', '4.5.0', '3.5', undefined])(
    'preserves linear PGV and PGA for producer %s',
    async (version) => {
      const feature = makeFeature('us1', 7);
      feature.properties.products = {
        shakemap: [
          {
            properties: {
              maxpgv: '4.43',
              maxpga: '1.669',
              ...(version ? { 'shakemap-code-version': version } : {}),
            },
          },
        ],
      };
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(feature)));
      const result = await makeService().getEvent('us1', createMockContext());
      expect(result.detail?.shakemap?.max_pgv).toBe(4.43);
      expect(result.detail?.shakemap?.max_pga).toBe(1.669);
    },
  );
});

describe('UsgsService.getEvent — lookup regressions', () => {
  it.each([200, 204])('maps an empty %s response to not_found', async (status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status })));
    await expect(makeService().getEvent('us1', createMockContext())).rejects.toMatchObject({
      code: JsonRpcErrorCode.NotFound,
    });
  });
  it.each(['', '  \r\n  '])('rejects blank ID %j without fetching', async (id) => {
    const fetchMock = vi.fn().mockResolvedValue(geojsonResponse([makeFeature('unrelated', 5)]));
    vi.stubGlobal('fetch', fetchMock);
    await expect(makeService().getEvent(id, createMockContext())).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('trims the ID before lookup and identity comparison', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json(makeFeature('us1', 5)));
    vi.stubGlobal('fetch', fetchMock);
    const result = await makeService().getEvent('  us1 \n', createMockContext());
    expect(result.event.id).toBe('us1');
    expect(new URL(String(fetchMock.mock.calls[0]?.[0])).searchParams.get('eventid')).toBe('us1');
  });

  it.each([
    ['collection', { type: 'FeatureCollection', features: [makeFeature('us1', 5)] }],
    ['empty collection', { type: 'FeatureCollection', features: [] }],
    ['unrelated feature', makeFeature('us2', 5)],
    ['partial alias', { ...makeFeature('us2', 5), properties: { ids: ',us10,other,' } }],
  ])('rejects a %s as not_found', async (_label, payload) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(payload)));
    await expect(makeService().getEvent('us1', createMockContext())).rejects.toMatchObject({
      code: JsonRpcErrorCode.NotFound,
    });
  });

  it.each(['Error 409: deleted\nRequest: http://private/query', 'unrelated body'])(
    'maps event HTTP 409 independently of body %j',
    async (body) => {
      const fetchMock = vi.fn().mockResolvedValue(new Response(body, { status: 409 }));
      vi.stubGlobal('fetch', fetchMock);
      const err = await makeService()
        .getEvent('ci41350791', createMockContext())
        .catch((e: unknown) => e);
      expect(err).toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        data: {
          reason: 'event_deleted',
          retryable: false,
          eventId: 'ci41350791',
        },
      });
      expect(JSON.stringify(err)).not.toContain('body');
      expect(JSON.stringify(err)).not.toContain('private');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it('keeps query HTTP 409 outside the event_deleted mapping', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('deleted', { status: 409 })));
    const err = await makeService()
      .searchEvents({ limit: 1 }, createMockContext())
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: JsonRpcErrorCode.Conflict, data: { status: 409 } });
  });

  it.each([
    ['reviewed', 'us1'],
    ['deleted', 'other'],
  ])('ignores enrichment for a %s record with ID %s', async (status, id) => {
    const record = makeFeature(id, 2);
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 409 }))
        .mockResolvedValueOnce(
          Response.json({ ...record, properties: { ...record.properties, status } }),
        ),
    );
    await expect(makeService().getEvent('us1', createMockContext())).rejects.toMatchObject({
      message: 'This earthquake event was deleted by USGS.',
      data: { reason: 'event_deleted', retryable: false },
    });
  });

  it('retains event_deleted when the remaining deadline expires during enrichment', async () => {
    vi.useFakeTimers();
    const at = Date.now();
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(async () => {
        vi.setSystemTime(at + CALL_DEADLINE_MS - 20);
        return new Response(null, { status: 409 });
      })
      .mockImplementationOnce(hang);
    vi.stubGlobal('fetch', fetchMock);
    const checked = expect(
      makeService().getEvent('us1', createMockContext()),
    ).rejects.toMatchObject({
      data: { reason: 'event_deleted', retryable: false },
    });
    await vi.advanceTimersByTimeAsync(20);
    await checked;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('propagates caller cancellation during the deleted-record lookup', async () => {
    const controller = new AbortController();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 409 }))
      .mockImplementationOnce((url: string, init?: RequestInit) => {
        const pending = hang(url, init);
        controller.abort();
        return pending;
      });
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      makeService().getEvent('us1', createMockContext({ signal: controller.signal })),
    ).rejects.toMatchObject({
      code: JsonRpcErrorCode.RequestCancelled,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['4.0.2+335.gcbad862', '4.43', 83.93141691026881],
    ['4.0.2+335.gcbad862.dirty', '4.639', 103.4408549906185],
    ['4.0.2+431.g3c0d2d0', '3.894', 49.10692187915726],
    ['4.0.2+431.g3c0d2d0', '-0.359', 0.6983743513515736],
    ['4.0.1+668.gabcdef0', '1', Math.E],
    ['4.0.1+669.g8a58dbe8', '1', 1],
    ['4.0.2+478.g03fa4602', '1', Math.E],
    ['4.0.2+479.g8a58dbe8', '1', 1],
    ['4.0.3+20.gabcdef0', '1', Math.E],
    ['4.0.3+21.g8a58dbe8', '1', 1],
    ['4.0.4+14.gabcdef0', '1', Math.E],
    ['4.0.4+15.g8a58dbe8', '1', 1],
    ['4.0.2+611.ga196957.dirty', '70.055', 70.055],
    ['4.0.2+0.g7c7cfcf.dirty', '1', Math.E],
    ['4.0.0+1.gabcdef0', '1', 1],
    ['4.0.2+335.gcbad862\n', '1', 1],
  ])('normalizes defective producer %s', async (version, maxpgv, expected) => {
    const feature = makeFeature('us1', 7);
    feature.properties.products = {
      shakemap: [
        {
          properties: {
            maxpgv,
            maxpga: '1.669',
            'shakemap-code-version': version,
          },
        },
      ],
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(feature)));
    const result = await makeService().getEvent('us1', createMockContext());
    expect(result.detail?.shakemap?.max_pgv).toBeCloseTo(expected, 8);
    expect(result.detail?.shakemap?.max_pga).toBe(1.669);
    expect(result.detail?.shakemap).toHaveProperty('code_version', version);
  });

  it.each([undefined, 'NaN', 'Infinity', '1000'])(
    'omits nonfinite or absent defective PGV %s',
    async (maxpgv) => {
      const feature = makeFeature('us1', 7);
      feature.properties.products = {
        shakemap: [
          {
            properties: {
              ...(maxpgv ? { maxpgv } : {}),
              'shakemap-code-version': '4.0.2+335.gcbad862',
            },
          },
        ],
      };
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(feature)));
      const result = await makeService().getEvent('us1', createMockContext());
      expect(result.detail?.shakemap).toEqual({ code_version: '4.0.2+335.gcbad862' });
    },
  );
});

describe('ShakeMap version parsing (timing)', () => {
  const shapes = [
    ['long build number', (size: number) => `4.0.2+${'9'.repeat(size)}.gabcdef0`],
    ['single trailing line break', (size: number) => `4.0.2+${'9'.repeat(size)}\n`],
    ['repeated line breaks', (size: number) => `4.0.2+${'9\r\n'.repeat(size / 3)}`],
  ] as const;

  function leastCpuMicros(version: string, batch: number): number {
    const product = { properties: { 'shakemap-code-version': version, maxpgv: '1' } };
    let least = Number.POSITIVE_INFINITY;
    for (let run = 0; run < 3; run++) {
      const before = process.threadCpuUsage();
      for (let call = 0; call < batch; call++) shakeMapMaxima(product);
      const spent = process.threadCpuUsage(before);
      least = Math.min(least, (spent.user + spent.system) / batch);
    }
    return least;
  }

  it.each(shapes)('bounds CPU on %s', { timeout: 0 }, (_shape, make) => {
    const baseline = make(5_000);
    leastCpuMicros(baseline, 20);
    for (let size = 10_000; size <= 320_000; size *= 2) {
      const input = make(size);
      const baselineCpu = leastCpuMicros(baseline, 100);
      const cpu = leastCpuMicros(input, 10);
      expect(cpu).toBeLessThan(100_000);
      if (size === 320_000) {
        const pairedBaseline = leastCpuMicros(baseline, 100);
        const pairedCpu = leastCpuMicros(input, 10);
        expect(
          Math.min(cpu / Math.max(baselineCpu, 1), pairedCpu / Math.max(pairedBaseline, 1)),
        ).toBeLessThan(256);
      }
    }
  });
});

describe('UsgsService.searchEvents — null magnitude normalization (issue #13)', () => {
  it('passes a null upstream mag through as magnitude null, not 0', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(geojsonResponse([makeFeature('us7000suvk', null)])),
    );

    const service = makeService();
    const result = await service.searchEvents({ limit: 10 }, createMockContext() as Context);

    expect(result.events[0]?.magnitude).toBeNull();
    expect(result.events[0]?.magnitude_type).toBe('unknown');
    vi.unstubAllGlobals();
  });

  it('preserves a real magnitude value', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(geojsonResponse([makeFeature('us1', 4.5)])));

    const service = makeService();
    const result = await service.searchEvents({ limit: 10 }, createMockContext() as Context);

    expect(result.events[0]?.magnitude).toBe(4.5);
    vi.unstubAllGlobals();
  });
});

describe('UsgsService.searchEvents — provenance normalization (issue #22)', () => {
  it('keeps the upstream-reported review status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(geojsonResponse([makeFeature('us1', 4.5)])));

    const service = makeService();
    const result = await service.searchEvents({ limit: 10 }, createMockContext() as Context);

    expect(result.events[0]?.status).toBe('reviewed');
    vi.unstubAllGlobals();
  });

  it('maps the contributor network to auth and leaves source_catalog absent', async () => {
    const feature = makeFeature('us1', 4.5);
    feature.properties.net = 'ci';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(geojsonResponse([feature])));

    const service = makeService();
    const result = await service.searchEvents({ limit: 10 }, createMockContext() as Context);

    expect(result.events[0]?.auth).toBe('ci');
    expect(result.events[0]).not.toHaveProperty('source_catalog');
    vi.unstubAllGlobals();
  });

  it('leaves tsunami null when a sparse payload omits the flag', async () => {
    const feature = makeFeature('us1', 4.5);
    delete feature.properties.tsunami;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(geojsonResponse([feature])));

    const service = makeService();
    const result = await service.searchEvents({ limit: 10 }, createMockContext() as Context);

    expect(result.events[0]?.tsunami).toBeNull();
    vi.unstubAllGlobals();
  });
});

describe('UsgsService.searchEvents — totalCount count sub-call (issue #11)', () => {
  it('fetches the real total via countEvents when results are truncated at the limit', async () => {
    const features = Array.from({ length: 3 }, (_, i) => makeFeature(`us${i}`, 5));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(geojsonResponse(features)));

    const service = makeService();
    const countSpy = vi
      .spyOn(service, 'countEvents')
      .mockResolvedValue({ count: 4821, maxAllowed: 20000, exceedsLimit: false });

    const params = { limit: 3, orderBy: 'time', minMagnitude: 5 };
    const result = await service.searchEvents(params, createMockContext() as Context);

    expect(result.count).toBe(3);
    expect(result.totalCount).toBe(4821);
    // Count sub-call reuses the query filters but strips limit/orderBy
    expect(countSpy).toHaveBeenCalledWith(
      { minMagnitude: 5 },
      expect.anything(),
      expect.any(Number),
    );
    vi.unstubAllGlobals();
  });

  it('does not make the count sub-call when results are below the limit', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(geojsonResponse([makeFeature('us1', 5)])));

    const service = makeService();
    const countSpy = vi.spyOn(service, 'countEvents');

    const result = await service.searchEvents({ limit: 10 }, createMockContext() as Context);

    expect(result.totalCount).toBe(1);
    expect(countSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('reports countUnavailable when the count sub-call fails (issue #36)', async () => {
    const features = Array.from({ length: 2 }, (_, i) => makeFeature(`us${i}`, 5));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(geojsonResponse(features)));

    const service = makeService();
    vi.spyOn(service, 'countEvents').mockRejectedValue(new Error('count endpoint down'));

    const result = await service.searchEvents({ limit: 2 }, createMockContext() as Context);

    // The search page itself still lands — only the total is lost.
    expect(result.count).toBe(2);
    expect(result.events).toHaveLength(2);
    expect(result.totalCount).toBeUndefined();
    expect(result.countUnavailable).toBe(true);
    vi.unstubAllGlobals();
  });

  it('leaves countUnavailable off when the count sub-call succeeds (issue #36)', async () => {
    const features = Array.from({ length: 2 }, (_, i) => makeFeature(`us${i}`, 5));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(geojsonResponse(features)));

    const service = makeService();
    vi.spyOn(service, 'countEvents').mockResolvedValue({
      count: 91,
      maxAllowed: 20000,
      exceedsLimit: false,
    });

    const result = await service.searchEvents({ limit: 2 }, createMockContext() as Context);

    expect(result.totalCount).toBe(91);
    expect(result).not.toHaveProperty('countUnavailable');
    vi.unstubAllGlobals();
  });

  it('leaves countUnavailable off when the count was never attempted (issue #36)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(geojsonResponse([makeFeature('us1', 5)])));

    const service = makeService();
    const countSpy = vi.spyOn(service, 'countEvents');

    const result = await service.searchEvents({ limit: 10 }, createMockContext() as Context);

    expect(countSpy).not.toHaveBeenCalled();
    expect(result).not.toHaveProperty('countUnavailable');
    vi.unstubAllGlobals();
  });
});

describe('UsgsService — FDSN offset forwarding (issue #19)', () => {
  it('sets the 1-based offset on the search querystring', async () => {
    const fetchMock = vi.fn().mockResolvedValue(geojsonResponse([makeFeature('us1', 5)]));
    vi.stubGlobal('fetch', fetchMock);

    const service = makeService();
    await service.searchEvents({ limit: 5, offset: 20001 }, createMockContext() as Context);

    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).toContain('offset=20001');
    expect(url).toContain('limit=5');
    vi.unstubAllGlobals();
  });

  it('omits offset from the querystring when not requested', async () => {
    const fetchMock = vi.fn().mockResolvedValue(geojsonResponse([makeFeature('us1', 5)]));
    vi.stubGlobal('fetch', fetchMock);

    const service = makeService();
    await service.searchEvents({ limit: 5 }, createMockContext() as Context);

    expect(String(fetchMock.mock.calls[0]?.[0])).not.toContain('offset=');
    vi.unstubAllGlobals();
  });

  it('strips offset from the totalCount sub-call — the total spans every page', async () => {
    const features = Array.from({ length: 3 }, (_, i) => makeFeature(`us${i}`, 5));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(geojsonResponse(features)));

    const service = makeService();
    const countSpy = vi
      .spyOn(service, 'countEvents')
      .mockResolvedValue({ count: 4821, maxAllowed: 20000, exceedsLimit: false });

    await service.searchEvents(
      { limit: 3, offset: 100, orderBy: 'time', minMagnitude: 5 },
      createMockContext() as Context,
    );

    expect(countSpy).toHaveBeenCalledWith(
      { minMagnitude: 5 },
      expect.anything(),
      expect.any(Number),
    );
    vi.unstubAllGlobals();
  });
});

describe('UsgsService — non-2xx surfaces as a status-mapped error (issue #20)', () => {
  it('raises the generic status-mapped error for a 400, not a query_too_broad reason', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response(
            'Error 400: Bad Request\n\n78824 matching events exceeds search limit of 20000. ' +
              'Modify the search to match fewer events.',
            { status: 400, statusText: 'Bad Request' },
          ),
        ),
    );

    const service = makeService();
    const err = await service
      .searchEvents({ minMagnitude: 0 }, createMockContext() as Context)
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect((err as { data?: { reason?: string } }).data?.reason).toBeUndefined();
    expect((err as { data?: { status?: number } }).data?.status).toBe(400);
    vi.unstubAllGlobals();
  });
});

describe('UsgsService — event type normalization and filter (issue #24)', () => {
  it.each(['quarry blast', 'explosion', 'ice quake'])(
    'carries the upstream %s classification through normalization',
    async (type) => {
      const feature = makeFeature('ci40000000', 1.5);
      feature.properties.type = type;
      feature.properties.title = `M 1.5 ${type} - 6 km S of Mojave, CA`;
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(geojsonResponse([feature])));

      const service = makeService();
      const result = await service.searchEvents({ limit: 10 }, createMockContext() as Context);

      expect(result.events[0]?.event_type).toBe(type);
      vi.unstubAllGlobals();
    },
  );

  it('omits event_type when the payload carries no type', async () => {
    const feature = makeFeature('us1', 4.5);
    delete feature.properties.type;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(geojsonResponse([feature])));

    const service = makeService();
    const result = await service.searchEvents({ limit: 10 }, createMockContext() as Context);

    expect(result.events[0]).not.toHaveProperty('event_type');
    vi.unstubAllGlobals();
  });

  it('forwards eventType as the FDSN eventtype parameter', async () => {
    const fetchMock = vi.fn().mockResolvedValue(geojsonResponse([makeFeature('us1', 5)]));
    vi.stubGlobal('fetch', fetchMock);

    const service = makeService();
    await service.searchEvents(
      { limit: 5, eventType: 'quarry blast' },
      createMockContext() as Context,
    );

    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('eventtype=quarry+blast');
    vi.unstubAllGlobals();
  });

  it('omits eventtype from the querystring when no filter was supplied', async () => {
    const fetchMock = vi.fn().mockResolvedValue(geojsonResponse([makeFeature('us1', 5)]));
    vi.stubGlobal('fetch', fetchMock);

    const service = makeService();
    await service.searchEvents({ limit: 5 }, createMockContext() as Context);

    expect(String(fetchMock.mock.calls[0]?.[0])).not.toContain('eventtype=');
    vi.unstubAllGlobals();
  });
});

/**
 * Shapes below mirror the live single-event response for the M7.5 Noto Peninsula
 * event (us6000m0xl): every product property is a string, and content files are
 * keyed by filename with the URL nested under `url`.
 */
function productRichFeature(): UsgsFeature {
  const feature = makeFeature('us6000m0xl', 7.5);
  feature.properties.products = {
    losspager: [
      {
        properties: { alertlevel: 'red', maxmmi: '9' },
        contents: {
          'json/losses.json': { url: 'https://earthquake.usgs.gov/…/json/losses.json' },
          'onepager.pdf': { url: 'https://earthquake.usgs.gov/…/onepager.pdf' },
        },
      },
    ],
    shakemap: [
      {
        properties: { maxmmi: '8.793', maxpga: '1.669', maxpgv: '120.336' },
        contents: {
          'download/intensity.jpg': { url: 'https://earthquake.usgs.gov/…/intensity.jpg' },
          'download/intensity_overlay.png': { url: 'https://earthquake.usgs.gov/…/overlay.png' },
        },
      },
    ],
    dyfi: [
      {
        properties: { 'num-responses': '420', numResp: '420', maxmmi: '8.9' },
        contents: {
          'us6000m0xl_ciim.jpg': { url: 'https://earthquake.usgs.gov/…/us6000m0xl_ciim.jpg' },
          'us6000m0xl_ciim_geo.jpg': { url: 'https://earthquake.usgs.gov/…/ciim_geo.jpg' },
        },
      },
    ],
    'moment-tensor': [
      {
        properties: {
          'scalar-moment': '2.27E+20',
          'derived-depth': '15.5',
          'nodal-plane-1-strike': '49.23',
          'nodal-plane-1-dip': '41.32',
          'nodal-plane-1-rake': '102.5',
          'nodal-plane-2-strike': '212.78',
          'nodal-plane-2-dip': '49.86',
          'nodal-plane-2-rake': '79.22',
        },
      },
    ],
    'ground-failure': [
      { properties: { 'landslide-alert': 'orange', 'liquefaction-alert': 'red' } },
    ],
    origin: [
      {
        properties: {
          'azimuthal-gap': '36',
          'num-stations-used': '282',
          'horizontal-error': '4.03',
          'vertical-error': '1.807',
          'review-status': 'reviewed',
        },
      },
    ],
    'finite-fault': [
      {
        properties: { 'model-length': '175.0000', 'model-width': '45.0000' },
        contents: { 'FFM.geojson': { url: 'https://earthquake.usgs.gov/…/FFM.geojson' } },
      },
    ],
    'phase-data': [{ properties: { 'azimuthal-gap': '36' } }],
  };
  return feature;
}

/** A bare automatic event: only origin and phase-data, every impact product absent. */
function bareFeature(): UsgsFeature {
  const feature = makeFeature('hv75008152', 2.1);
  feature.properties.status = 'automatic';
  feature.properties.products = {
    origin: [{ properties: { 'azimuthal-gap': '178', 'num-stations-used': '9' } }],
    'phase-data': [{ properties: { 'azimuthal-gap': '178' } }],
  };
  return feature;
}

describe('UsgsService.getEvent — product projection (issue #25)', () => {
  it('keeps a complete preferred plane even without its counterpart', async () => {
    const feature = makeFeature('us1', 7);
    feature.properties.products = {
      'moment-tensor': [
        {
          properties: {
            'nodal-plane-1-strike': '0',
            'nodal-plane-1-dip': '84',
            'nodal-plane-1-rake': '-6',
          },
        },
        {
          properties: {
            'nodal-plane-2-strike': '10',
            'nodal-plane-2-dip': '20',
            'nodal-plane-2-rake': '30',
          },
        },
      ],
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(feature)));

    const { detail } = await makeService().getEvent('us1', createMockContext());
    expect(detail?.moment_tensor?.nodal_plane_1).toEqual({ strike: 0, dip: 84, rake: -6 });
    expect(detail?.moment_tensor).not.toHaveProperty('nodal_plane_2');
    expect(detail?.moment_tensor?.nodal_planes_from).toEqual({ product: 'moment-tensor' });
  });

  it('takes planes from the first complete tensor and metadata from the preferred tensor', async () => {
    const feature = productRichFeature();
    const complete = feature.properties.products?.['moment-tensor']?.[0];
    feature.properties.products = {
      'moment-tensor': [
        {
          source: 'ci',
          updateTime: 1791570479000,
          properties: {
            'scalar-moment': '2.711E+19',
            'derived-depth': '8',
            'percent-double-couple': '0.97',
          },
        },
        { code: 'incomplete', properties: { 'nodal-plane-2-strike': '10' } },
        {
          ...complete,
          source: 'us',
          code: 'us_70004bn0_mww',
          updateTime: 1791570479040,
          properties: { ...complete?.properties, 'derived-magnitude': '7.1' },
        },
      ],
      'focal-mechanism': [complete ?? {}],
    };
    const fetchMock = vi.fn().mockResolvedValue(Response.json(feature));
    vi.stubGlobal('fetch', fetchMock);

    const { detail } = await makeService().getEvent(feature.id, createMockContext());
    expect(detail?.moment_tensor).toEqual({
      scalar_moment_nm: 2.711e19,
      derived_depth_km: 8,
      percent_double_couple: 0.97,
      source: 'ci',
      version_updated: '2026-10-09T18:27:59.000Z',
      nodal_plane_1: { strike: 49.23, dip: 41.32, rake: 102.5 },
      nodal_plane_2: { strike: 212.78, dip: 49.86, rake: 79.22 },
      nodal_planes_from: {
        product: 'moment-tensor',
        source: 'us',
        code: 'us_70004bn0_mww',
        version_updated: '2026-10-09T18:27:59.040Z',
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('projects focal-only planes with only the identifiers the product publishes', async () => {
    const feature = productRichFeature();
    const complete = feature.properties.products?.['moment-tensor']?.[0];
    feature.properties.products = {
      'focal-mechanism': [
        { properties: { 'nodal-plane-1-strike': '0', 'nodal-plane-1-rake': 'Infinity' } },
        { updateTime: 1791570479040, properties: { ...complete?.properties } },
      ],
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(feature)));

    const { detail } = await makeService().getEvent(feature.id, createMockContext());
    expect(detail?.moment_tensor).toEqual({
      nodal_plane_1: { strike: 49.23, dip: 41.32, rake: 102.5 },
      nodal_plane_2: { strike: 212.78, dip: 49.86, rake: 79.22 },
      nodal_planes_from: {
        product: 'focal-mechanism',
        version_updated: '2026-10-09T18:27:59.040Z',
      },
    });
  });

  it.each([
    [undefined, '17.63', 0.1763, true],
    [undefined, '18.86', 0.1886, true],
    [undefined, '1.669', 1.669, false],
    ['4.0.1+43.g5acd83d.dirty', '-2.161', 0.11520985356036893, false],
    ['4.0.1+102.g564a244b', '0.118', 0.118, false],
    ['4.5.0', '0.448', 0.448, false],
  ])(
    'normalizes PGA from version %s and published value %s',
    async (version, maxpga, expected, legacy) => {
      const feature = makeFeature('us1', 7);
      feature.properties.products = {
        shakemap: [
          {
            ...(legacy ? { contents: { 'download/grid.xyz.zip': {} } } : {}),
            properties: { 'shakemap-code-version': version, maxpga },
          },
        ],
      };
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(feature)));

      const { detail } = await makeService().getEvent('us1', createMockContext());
      expect(detail?.shakemap?.max_pga).toBeCloseTo(expected, 10);
    },
  );

  it('projects every product group from a product-rich event', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(productRichFeature())));

    const service = makeService();
    const { event, detail } = await service.getEvent('us6000m0xl', createMockContext() as Context);

    expect(event.id).toBe('us6000m0xl');
    expect(detail).toEqual({
      losspager: {
        alert_level: 'red',
        report_url: 'https://earthquake.usgs.gov/…/onepager.pdf',
      },
      shakemap: {
        max_mmi: 8.793,
        max_pga: 1.669,
        max_pgv: 120.336,
        intensity_map_url: 'https://earthquake.usgs.gov/…/intensity.jpg',
      },
      dyfi: {
        responses: 420,
        max_cdi: 8.9,
        map_url: 'https://earthquake.usgs.gov/…/us6000m0xl_ciim.jpg',
      },
      moment_tensor: {
        scalar_moment_nm: 2.27e20,
        derived_depth_km: 15.5,
        nodal_plane_1: { strike: 49.23, dip: 41.32, rake: 102.5 },
        nodal_plane_2: { strike: 212.78, dip: 49.86, rake: 79.22 },
        nodal_planes_from: { product: 'moment-tensor' },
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
        model_url: 'https://earthquake.usgs.gov/…/FFM.geojson',
      },
    });
    vi.unstubAllGlobals();
  });

  it('omits absent product groups on a bare automatic event rather than nulling them', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(bareFeature())));

    const service = makeService();
    const { detail } = await service.getEvent('hv75008152', createMockContext() as Context);

    expect(detail).toEqual({ origin: { azimuthal_gap_deg: 178, num_stations_used: 9 } });
    for (const group of [
      'losspager',
      'shakemap',
      'dyfi',
      'moment_tensor',
      'ground_failure',
      'finite_fault',
    ]) {
      expect(detail).not.toHaveProperty(group);
    }
    vi.unstubAllGlobals();
  });

  it('passes the origin depth type through verbatim and leaves it absent when unpublished', async () => {
    const fixed = makeFeature('us6000u4j2', 6.9);
    fixed.properties.products = {
      origin: [{ properties: { 'vertical-error': '1.856', 'depth-type': 'operator assigned' } }],
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(fixed)));
    const { detail } = await makeService().getEvent('us6000u4j2', createMockContext() as Context);
    expect(detail?.origin).toEqual({ depth_error_km: 1.856, depth_type: 'operator assigned' });

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(bareFeature())));
    const bare = await makeService().getEvent('hv75008152', createMockContext() as Context);
    expect(bare.detail?.origin).not.toHaveProperty('depth_type');
  });

  it('leaves detail absent entirely when the event carries no products', async () => {
    const feature = makeFeature('nc12345678', 1.1);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(feature)));

    const service = makeService();
    const result = await service.getEvent('nc12345678', createMockContext() as Context);

    expect(result).not.toHaveProperty('detail');
    expect(result.event.id).toBe('nc12345678');
    vi.unstubAllGlobals();
  });

  it('drops a nodal plane missing one of its three angles', async () => {
    const feature = makeFeature('us1', 6.2);
    feature.properties.products = {
      'moment-tensor': [
        {
          properties: {
            'scalar-moment': '1.5E+18',
            'nodal-plane-1-strike': '49.23',
            'nodal-plane-1-dip': '41.32',
          },
        },
      ],
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(feature)));

    const service = makeService();
    const { detail } = await service.getEvent('us1', createMockContext() as Context);

    expect(detail?.moment_tensor).toEqual({ scalar_moment_nm: 1.5e18 });
    vi.unstubAllGlobals();
  });

  it('skips an unparseable numeric property instead of emitting NaN', async () => {
    const feature = makeFeature('us1', 6.2);
    feature.properties.products = {
      shakemap: [{ properties: { maxmmi: 'n/a', maxpga: '1.5' } }],
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(feature)));

    const service = makeService();
    const { detail } = await service.getEvent('us1', createMockContext() as Context);

    expect(detail?.shakemap).toEqual({ max_pga: 1.5 });
    vi.unstubAllGlobals();
  });

  it('leaves list normalization untouched — products never reach a search result', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(geojsonResponse([productRichFeature()])));

    const service = makeService();
    const result = await service.searchEvents({ limit: 10 }, createMockContext() as Context);

    expect(result.events[0]).not.toHaveProperty('detail');
    expect(result.events[0]).not.toHaveProperty('products');
    vi.unstubAllGlobals();
  });
});

describe('UsgsService.getEvent — detail.origin and the at placeholders (issue #112)', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** detail.origin of an event whose preferred origin product has these properties. */
  const detailOrigin = async (source: string, properties: Record<string, string>) => {
    const feature = makeFeature('us7000t1bu', 5.5);
    feature.properties.products = { origin: [{ source, properties }] };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(feature)));
    return (await makeService().getEvent('us7000t1bu', createMockContext() as Context)).detail
      ?.origin;
  };

  it('keeps the zero errors of any other network', async () => {
    expect(
      await detailOrigin('ak', {
        'horizontal-error': '0.0',
        'vertical-error': '0',
        'azimuthal-gap': '50',
      }),
    ).toEqual({ azimuthal_gap_deg: 50, horizontal_error_km: 0, depth_error_km: 0 });
  });

  it('omits the zero errors an at origin publishes and keeps a real one', async () => {
    expect(
      await detailOrigin('at', {
        'horizontal-error': '0',
        'vertical-error': '0.0',
        'azimuthal-gap': '50',
      }),
    ).toEqual({ azimuthal_gap_deg: 50 });
    expect(await detailOrigin('at', { 'horizontal-error': '10', 'vertical-error': '0' })).toEqual({
      horizontal_error_km: 10,
    });
  });
});

describe('UsgsService.getEvent — USGS event page URL extraction (issue #83)', () => {
  it.each([
    ['https://earthquake.usgs.gov/earthquakes/eventpage/ci38457511', 'ci38457511'],
    ['https://earthquake.usgs.gov/earthquakes/eventpage/ci38457511/', 'ci38457511'],
    ['https://earthquake.usgs.gov/earthquakes/eventpage/ci38457511/executive', 'ci38457511'],
    ['https://earthquake.usgs.gov/earthquakes/eventpage/ci38457511/dyfi/intensity', 'ci38457511'],
    [
      'https://earthquake.usgs.gov/earthquakes/eventpage/ci38457511/origin/detail?x=1#y',
      'ci38457511',
    ],
    ['http://earthquake.usgs.gov/earthquakes/eventpage/ci38457511', 'ci38457511'],
    ['HTTPS://EARTHQUAKE.USGS.GOV/earthquakes/eventpage/ci38457511/', 'ci38457511'],
    ['earthquake.usgs.gov/earthquakes/eventpage/ci38457511', 'ci38457511'],
    ['  EARTHQUAKE.USGS.GOV/earthquakes/eventpage/ci38457511/pager  ', 'ci38457511'],
  ])('extracts event ID from %s before fetching', async (input, expectedId) => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json(makeFeature(expectedId, 7.1)));
    vi.stubGlobal('fetch', fetchMock);
    const result = await makeService().getEvent(input, createMockContext());
    expect(result.event.id).toBe(expectedId);
    expect(new URL(String(fetchMock.mock.calls[0]?.[0])).searchParams.get('eventid')).toBe(
      expectedId,
    );
  });

  it('resolves an alias inside a USGS URL to the canonical event ID', async () => {
    const feature = makeFeature('ci38457511', 7.1);
    feature.properties.ids = ',ci38457511,us70004bn0,';
    const fetchMock = vi.fn().mockResolvedValue(Response.json(feature));
    vi.stubGlobal('fetch', fetchMock);
    const result = await makeService().getEvent(
      'https://earthquake.usgs.gov/earthquakes/eventpage/us70004bn0/executive',
      createMockContext(),
    );
    expect(result.event.id).toBe('ci38457511');
    expect(new URL(String(fetchMock.mock.calls[0]?.[0])).searchParams.get('eventid')).toBe(
      'us70004bn0',
    );
  });

  it.each([
    'https://example.com/eventpage/ci38457511',
    'https://earthquake.usgs.gov.evil.com/earthquakes/eventpage/ci38457511',
    'https://earthquake.usgs.gov/',
    'https://earthquake.usgs.gov/earthquakes/eventpage/',
    'https://earthquake.usgs.gov/earthquakes/eventpage/.',
    'https://earthquake.usgs.gov/earthquakes/eventpage/..',
    'https://earthquake.usgs.gov/earthquakes/eventpage/%2e%2e',
    'https://earthquake.usgs.gov/earthquakes/eventpage/ci38457511/..',
    'https://earthquake.usgs.gov/earthquakes/eventpage/foo/../ci38457511',
    'https://earthquake.usgs.gov/earthquakes/eventpage/ci38457511%20bad',
    'https://earthquake.usgs.gov/earthquakes/eventpage/ci38457511 bad',
    'https://user:pass@earthquake.usgs.gov/earthquakes/eventpage/ci38457511',
    'https://earthquake.usgs.gov:8443/earthquakes/eventpage/ci38457511',
    'https://earthquake.usgs.gov:443/earthquakes/eventpage/ci38457511',
    'http://earthquake.usgs.gov:80/earthquakes/eventpage/ci38457511',
    'ftp://earthquake.usgs.gov/earthquakes/eventpage/ci38457511',
    'earthquake.usgs.gov',
    'earthquake.usgs.gov?x=1',
    'earthquake.usgs.gov#tab',
    'earthquake.usgs.gov /earthquakes/eventpage/ci38457511',
    'earthquake.usgs.gov\\earthquakes/eventpage/ci38457511',
    'user:pass@earthquake.usgs.gov/earthquakes/eventpage/ci38457511',
    'earthquake.usgs.gov/earthquakes/map/',
    'earthquake.usgs.gov:443/earthquakes/eventpage/ci38457511',
    'https://earthquake.usgs.gov/earthquakes/eventpage/20190706_0000043',
  ])('rejects invalid URL %s with ValidationError and no fetch', async (badUrl) => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const err = (await makeService()
      .getEvent(badUrl, createMockContext())
      .catch((e: unknown) => e)) as { code?: number; message?: string };
    expect(err.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(err.message).toContain('https://earthquake.usgs.gov/earthquakes/eventpage/<id>');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('UsgsService.getEvent — ground_failure estimates (issue #85)', () => {
  it('projects landslide and liquefaction hazard and population estimates beside alerts', async () => {
    const feature = makeFeature('us6000u18k', 7.7);
    feature.properties.products = {
      'ground-failure': [
        {
          properties: {
            'landslide-alert': 'orange',
            'landslide-hazard-alert-value': '59.0',
            'landslide-hazard-alert-color': 'orange',
            'landslide-hazard-1std': '50.73791641254111, 67.59232008309618',
            'landslide-population-alert-value': '170',
            'landslide-population-alert-color': 'yellow',
            'landslide-population-1std': '155.03036125719635, 179.0264399783763',
            'liquefaction-alert': 'orange',
            'liquefaction-hazard-alert-value': '850.0',
            'liquefaction-hazard-alert-color': 'orange',
            'liquefaction-hazard-1std': '810.0862783499688, 889.6562945243137',
            'liquefaction-population-alert-value': '30000',
            'liquefaction-population-alert-color': 'orange',
            'liquefaction-population-1std': '27389.767927527817, 33278.365410562896',
          },
        },
      ],
    };
    const fetchMock = vi.fn().mockResolvedValue(Response.json(feature));
    vi.stubGlobal('fetch', fetchMock);

    const { detail } = await makeService().getEvent('us6000u18k', createMockContext());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(detail?.ground_failure).toEqual({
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
    });
  });

  it('preserves fractional values like 0.091 and zero-exposure green values while omitting "None" 1-std', async () => {
    const fractional = makeFeature('nc72282711', 6.0);
    fractional.properties.products = {
      'ground-failure': [
        {
          properties: {
            'landslide-alert': 'green',
            'landslide-hazard-alert-value': '0.091',
            'landslide-hazard-alert-color': 'green',
            'landslide-hazard-1std': '0.08700392672004692, 0.09468854760369301',
            'landslide-population-alert-value': '34',
            'landslide-population-alert-color': 'green',
            'landslide-population-1std': '25.27436035086122, 43.192850531102856',
          },
        },
      ],
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(fractional)));
    const fracRes = await makeService().getEvent('nc72282711', createMockContext());
    expect(fracRes.detail?.ground_failure).toEqual({
      landslide_alert: 'green',
      landslide: {
        aggregate_hazard: 0.091,
        hazard_alert: 'green',
        hazard_1std: [0.08700392672004692, 0.09468854760369301],
        population: 34,
        population_alert: 'green',
        population_1std: [25.27436035086122, 43.192850531102856],
      },
    });
    expect(fracRes.detail?.ground_failure).not.toHaveProperty('liquefaction');

    const zeroExposure = makeFeature('us6000ufaf', 5.7);
    zeroExposure.properties.products = {
      'ground-failure': [
        {
          properties: {
            'landslide-alert': 'green',
            'landslide-hazard-alert-value': '0.0',
            'landslide-hazard-alert-color': 'green',
            'landslide-hazard-1std': 'None',
            'landslide-population-alert-value': '0',
            'landslide-population-alert-color': 'green',
            'landslide-population-1std': 'None',
            'liquefaction-alert': 'green',
            'liquefaction-hazard-alert-value': '0.0',
            'liquefaction-hazard-alert-color': 'green',
            'liquefaction-hazard-1std': 'None',
            'liquefaction-population-alert-value': '0',
            'liquefaction-population-alert-color': 'green',
            'liquefaction-population-1std': 'None',
          },
        },
      ],
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(zeroExposure)));
    const zeroRes = await makeService().getEvent('us6000ufaf', createMockContext());
    expect(zeroRes.detail?.ground_failure).toEqual({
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
    });
  });

  it.each(['', 'None', 'NaN, 1', 'Infinity, 1', '1', '1, 2, 3', '1, ', ', 2'])(
    'omits malformed 1-std interval %j without failing the lookup',
    async (badInterval) => {
      const feature = makeFeature('us1', 6.5);
      feature.properties.products = {
        'ground-failure': [
          {
            properties: {
              'landslide-hazard-alert-value': '12',
              'landslide-hazard-1std': badInterval,
              'landslide-population-1std': badInterval,
            },
          },
        ],
      };
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(feature)));
      const { detail } = await makeService().getEvent('us1', createMockContext());
      expect(detail?.ground_failure).toEqual({
        landslide: { aggregate_hazard: 12 },
      });
    },
  );

  it('omits ground_failure entirely when no alert or estimate field survives', async () => {
    const feature = makeFeature('us1', 5.5);
    feature.properties.products = {
      'ground-failure': [
        {
          properties: {
            'landslide-hazard-1std': 'None',
            'liquefaction-population-alert-value': 'not-a-number',
          },
        },
      ],
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(feature)));
    const result = await makeService().getEvent('us1', createMockContext());
    expect(result).not.toHaveProperty('detail');
  });
});

describe('UsgsService — PAGER alert level is a minimum, not an exact match (issue #31)', () => {
  /**
   * `'minalertlevel=green'` contains `'alertlevel=green'` as a literal substring, so a
   * `not.toContain('alertlevel=green')` assertion passes even with the bug present. Every
   * check below anchors on a parameter boundary instead.
   */
  const bareAlertLevelParam = /[?&]alertlevel=/;

  it.each(['green', 'yellow', 'orange', 'red'])(
    'sends %s as minalertlevel on a search, never the exact-match alertlevel',
    async (level) => {
      const fetchMock = vi.fn().mockResolvedValue(geojsonResponse([makeFeature('us1', 5)]));
      vi.stubGlobal('fetch', fetchMock);

      const service = makeService();
      await service.searchEvents({ limit: 5, alertLevel: level }, createMockContext() as Context);

      const url = String(fetchMock.mock.calls[0]?.[0]);
      expect(url).toContain(`minalertlevel=${level}`);
      expect(bareAlertLevelParam.test(url)).toBe(false);
      vi.unstubAllGlobals();
    },
  );

  it('sends minalertlevel on a count too — both tools share the builder', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ count: 934, maxAllowed: 20000 }), { status: 200 }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const service = makeService();
    await service.countEvents({ alertLevel: 'green' }, createMockContext() as Context);

    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).toContain('minalertlevel=green');
    expect(bareAlertLevelParam.test(url)).toBe(false);
    vi.unstubAllGlobals();
  });

  it('omits both alert parameters when no alert_level filter was supplied', async () => {
    const fetchMock = vi.fn().mockResolvedValue(geojsonResponse([makeFeature('us1', 5)]));
    vi.stubGlobal('fetch', fetchMock);

    const service = makeService();
    await service.searchEvents({ limit: 5 }, createMockContext() as Context);

    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).not.toContain('minalertlevel=');
    expect(bareAlertLevelParam.test(url)).toBe(false);
    vi.unstubAllGlobals();
  });
});

describe('UsgsService — bounding-box forwarding (issue #37)', () => {
  it('forwards all four box parameters under their verbatim FDSN names, unconverted', async () => {
    const fetchMock = vi.fn().mockResolvedValue(geojsonResponse([makeFeature('us1', 5)]));
    vi.stubGlobal('fetch', fetchMock);

    const service = makeService();
    await service.searchEvents(
      { limit: 5, minLatitude: 32.5, maxLatitude: 42, minLongitude: -125, maxLongitude: -114 },
      createMockContext() as Context,
    );

    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(url.searchParams.get('minlatitude')).toBe('32.5');
    expect(url.searchParams.get('maxlatitude')).toBe('42');
    expect(url.searchParams.get('minlongitude')).toBe('-125');
    expect(url.searchParams.get('maxlongitude')).toBe('-114');
    vi.unstubAllGlobals();
  });

  it('forwards a literal 0 edge — the equator and prime meridian are real constraints', async () => {
    const fetchMock = vi.fn().mockResolvedValue(geojsonResponse([makeFeature('us1', 5)]));
    vi.stubGlobal('fetch', fetchMock);

    const service = makeService();
    await service.searchEvents(
      { limit: 5, minLatitude: 0, minLongitude: 0, maxLongitude: 0 },
      createMockContext() as Context,
    );

    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(url.searchParams.get('minlatitude')).toBe('0');
    expect(url.searchParams.get('minlongitude')).toBe('0');
    expect(url.searchParams.get('maxlongitude')).toBe('0');
    expect(url.searchParams.has('maxlatitude')).toBe(false);
    vi.unstubAllGlobals();
  });

  it('forwards an extended-range antimeridian box verbatim', async () => {
    const fetchMock = vi.fn().mockResolvedValue(geojsonResponse([makeFeature('us1', 5)]));
    vi.stubGlobal('fetch', fetchMock);

    const service = makeService();
    await service.searchEvents(
      { limit: 5, minLongitude: 170, maxLongitude: 190 },
      createMockContext() as Context,
    );

    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(url.searchParams.get('minlongitude')).toBe('170');
    expect(url.searchParams.get('maxlongitude')).toBe('190');
    vi.unstubAllGlobals();
  });

  it('sends the box alongside the circle group rather than replacing it', async () => {
    const fetchMock = vi.fn().mockResolvedValue(geojsonResponse([makeFeature('us1', 5)]));
    vi.stubGlobal('fetch', fetchMock);

    const service = makeService();
    await service.searchEvents(
      {
        limit: 5,
        latitude: 35,
        longitude: -120,
        radiusKm: 500,
        minLatitude: 30,
        maxLatitude: 40,
      },
      createMockContext() as Context,
    );

    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(url.searchParams.get('maxradiuskm')).toBe('500');
    expect(url.searchParams.get('minlatitude')).toBe('30');
    expect(url.searchParams.get('maxlatitude')).toBe('40');
    vi.unstubAllGlobals();
  });

  it('omits every box parameter when none was supplied', async () => {
    const fetchMock = vi.fn().mockResolvedValue(geojsonResponse([makeFeature('us1', 5)]));
    vi.stubGlobal('fetch', fetchMock);

    const service = makeService();
    await service.searchEvents({ limit: 5 }, createMockContext() as Context);

    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    for (const name of ['minlatitude', 'maxlatitude', 'minlongitude', 'maxlongitude']) {
      expect(url.searchParams.has(name)).toBe(false);
    }
    vi.unstubAllGlobals();
  });
});

describe('UsgsService — no filter is dropped by a truthy check (issues #29, #32)', () => {
  it.each([
    ['startTime', 'starttime'],
    ['endTime', 'endtime'],
    ['updatedAfter', 'updatedafter'],
    ['eventType', 'eventtype'],
  ])('sends an empty %s rather than silently dropping it', async (field, param) => {
    const fetchMock = vi.fn().mockResolvedValue(geojsonResponse([makeFeature('us1', 5)]));
    vi.stubGlobal('fetch', fetchMock);

    const service = makeService();
    await service.searchEvents({ limit: 5, [field]: '' }, createMockContext() as Context);

    // Empty is byte-identical to absent upstream, but it must be *present* in the
    // querystring so a queryEcho built from the same params can never over-report.
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(url.searchParams.has(param)).toBe(true);
    expect(url.searchParams.get(param)).toBe('');
    vi.unstubAllGlobals();
  });
});

describe('UsgsService — intensity filters (issue #65)', () => {
  /** Answer the FDSN query and count endpoints, record each URL, and reject any other request. */
  function stubFdsn() {
    const urls: URL[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        urls.push(url);
        if (url.origin === 'https://earthquake.usgs.gov') {
          if (url.pathname === '/fdsnws/event/1/count') return Response.json({ count: 9 });
          if (url.pathname === '/fdsnws/event/1/query')
            return geojsonResponse([makeFeature('us1', 5)]);
        }
        throw new Error(`unexpected fetch ${url.href}`);
      }),
    );
    return urls;
  }

  it('sends minMmi and minCdi as minmmi and mincdi on the query and the count', async () => {
    const urls = stubFdsn();
    const service = makeService();
    await service.searchEvents({ limit: 5, minMmi: 7, minCdi: 6.5 }, createMockContext());
    await service.countEvents({ minMmi: 1, minCdi: 12 }, createMockContext());

    expect(
      urls.map((url) => [url.searchParams.get('minmmi'), url.searchParams.get('mincdi')]),
    ).toEqual([
      ['7', '6.5'],
      ['1', '12'],
    ]);
  });

  it('leaves both out of the request when neither was supplied', async () => {
    const urls = stubFdsn();
    await makeService().searchEvents({ limit: 5, minMagnitude: 5 }, createMockContext());

    expect(urls).toHaveLength(1);
    expect(urls[0]?.searchParams.has('minmmi')).toBe(false);
    expect(urls[0]?.searchParams.has('mincdi')).toBe(false);
  });
});

describe('UsgsService — associated network IDs (issue #53)', () => {
  /** Normalize one feature carrying `ids` through the list path. */
  async function normalized(id: string, ids: string | undefined) {
    const feature = makeFeature(id, 5);
    if (ids !== undefined) feature.properties.ids = ids;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(geojsonResponse([feature])));
    const { events } = await makeService().searchEvents({ limit: 10 }, createMockContext());
    return events[0];
  }

  // `ids` values are verbatim from live USGS records.
  it.each([
    [
      'ci38457511',
      ',ci38457511,us70004bn0,at00pu7alg,pt19187000,iscgem616203758,',
      ['us70004bn0', 'at00pu7alg', 'pt19187000', 'iscgem616203758'],
    ],
    // The canonical ID is not always first; the others keep upstream order around it.
    [
      'us6000qw60',
      ',at00t06p1k,us6000qw60,pt25210002,usauto6000qw60,',
      ['at00t06p1k', 'pt25210002', 'usauto6000qw60'],
    ],
    // A record whose canonical ID is missing from `ids` keeps every listed entry.
    ['official20110311054624120_30', ',usc0001xgp,', ['usc0001xgp']],
  ])('lists the IDs %s carries besides its own', async (id, ids, expected) => {
    expect((await normalized(id, ids))?.associated_ids).toStrictEqual(expected);
  });

  it.each([
    ['only its own ID', ',us6000m0yg,'],
    ['an empty wrapper', ',,'],
    ['no ids field', undefined],
  ])('omits associated_ids for %s', async (_label, ids) => {
    expect(await normalized('us6000m0yg', ids)).not.toHaveProperty('associated_ids');
  });

  it('carries associated_ids through the real-time feed', async () => {
    const feature = makeFeature('nc75458907', 5);
    feature.properties.ids = ',nc75458907,us7000ttnj,';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(geojsonResponse([feature])));
    const { events } = await makeService().getFeed('all', 'day', createMockContext());
    expect(events[0]?.associated_ids).toStrictEqual(['us7000ttnj']);
  });
});

describe('UsgsService — a 2xx body that cannot be read (issue #60)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('fails an unparseable body as malformed_response in one request', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"type":"FeatureCollection",'));
    vi.stubGlobal('fetch', fetchMock);
    const err = await makeService()
      .searchEvents({ limit: 10 }, createMockContext())
      .catch((e: unknown) => e);
    expect(err).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: 'USGS returned a response in an unexpected format.',
      data: { reason: 'malformed_response' },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries a connection dropped mid-body, then reports the attempts it spent', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"count":'));
              controller.error(new TypeError('terminated'));
            },
          }),
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const pending = makeService()
      .countEvents({}, createMockContext())
      .catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    const err = await pending;
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(err).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message:
        'USGS closed the connection before the response was complete. (failed after 4 attempts)',
      data: { retryAttempts: 4, operation: 'UsgsService.countEvents' },
    });
    expect((err as { data?: object }).data).not.toHaveProperty('reason');
  });
});

describe('UsgsService — a field USGS always publishes is never invented (issue #61)', () => {
  const malformed = {
    code: JsonRpcErrorCode.ServiceUnavailable,
    message: 'USGS returned a response in an unexpected format.',
    data: { reason: 'malformed_response' },
  };

  /** A feature as raw JSON, so a required key can be removed outright. */
  function rawFeature(edit: (feature: Record<string, unknown>) => void) {
    const feature = JSON.parse(JSON.stringify(makeFeature('us1', 4.5))) as Record<string, unknown>;
    edit(feature);
    return feature;
  }
  const props = (feature: Record<string, unknown>) => feature.properties as Record<string, unknown>;

  function page(feature: object, metadata: object = { generated: 1748736000000, count: 1 }) {
    return new Response(
      JSON.stringify({ type: 'FeatureCollection', features: [feature], metadata }),
    );
  }

  it.each([
    ['no id', (f: Record<string, unknown>) => delete f.id],
    ['a null origin time', (f: Record<string, unknown>) => (props(f).time = null)],
    ['no origin time', (f: Record<string, unknown>) => delete props(f).time],
    ['a null update time', (f: Record<string, unknown>) => (props(f).updated = null)],
  ])('fails a search page holding a record with %s in one request', async (_label, edit) => {
    const fetchMock = vi.fn().mockResolvedValue(page(rawFeature(edit)));
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      makeService().searchEvents({ limit: 10 }, createMockContext()),
    ).rejects.toMatchObject(malformed);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a record with a null origin time', page(rawFeature((f) => (props(f).time = null)))],
    ['no generation time', page(makeFeature('us1', 4.5), { count: 1 })],
  ])('fails a feed with %s in one request', async (_label, body) => {
    const fetchMock = vi.fn().mockResolvedValue(body);
    vi.stubGlobal('fetch', fetchMock);
    await expect(makeService().getFeed('all', 'day', createMockContext())).rejects.toMatchObject(
      malformed,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['no id', (f: Record<string, unknown>) => delete f.id],
    ['a null origin time', (f: Record<string, unknown>) => (props(f).time = null)],
  ])('fails an event lookup whose Feature has %s in one request', async (_label, edit) => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json(rawFeature(edit)));
    vi.stubGlobal('fetch', fetchMock);
    await expect(makeService().getEvent('us1', createMockContext())).rejects.toMatchObject(
      malformed,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an absent status', undefined, null],
    ['an unrecognized status', 'manual', null],
    ['automatic', 'automatic', 'automatic'],
    ['reviewed', 'reviewed', 'reviewed'],
    ['deleted', 'deleted', 'deleted'],
  ])('normalizes %s (%s) to %s', async (_label, status, expected) => {
    const feature = makeFeature('us1', 4.5);
    if (status === undefined) delete feature.properties.status;
    else feature.properties.status = status;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(geojsonResponse([feature])));
    const { events } = await makeService().searchEvents({ limit: 10 }, createMockContext());
    expect(events[0]?.status).toBe(expected);
    const rendered = formatEvent(EarthquakeEventSchema.parse(events[0])).join('\n');
    expect(rendered).toContain(`Status: ${expected ?? 'not published by source'}`);
  });
});

describe('UsgsService — a record that is not a readable feature fails as malformed (issue #60)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const malformed = {
    code: JsonRpcErrorCode.ServiceUnavailable,
    message: 'USGS returned a response in an unexpected format.',
    data: { reason: 'malformed_response' },
  };

  /** makeFeature as raw JSON, so any member can take a value its type rules out. */
  const raw = () => JSON.parse(JSON.stringify(makeFeature('us1', 4.5))) as Record<string, unknown>;
  const withGeometry = (geometry: unknown) => ({ ...raw(), geometry });
  const withCoordinates = (coordinates: unknown) => withGeometry({ type: 'Point', coordinates });
  const { geometry: _geometry, ...noGeometry } = raw();

  /** Run a lookup to completion under fake timers, so a retried failure shows its attempts. */
  async function settle(pending: Promise<unknown>) {
    const settled = pending.catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    return settled;
  }

  it.each([
    ['a null entry', null],
    ['null properties', { ...raw(), properties: null }],
    ['no geometry', noGeometry],
    ['a null geometry', withGeometry(null)],
    ['a non-point geometry', withGeometry({ type: 'MultiPoint', coordinates: [[-178.5, 52, 33]] })],
    ['no coordinates', withGeometry({ type: 'Point' })],
    ['a string longitude', withCoordinates(['-178.5', 52, 33])],
    ['a null latitude', withCoordinates([-178.5, null, 33])],
    ['no depth', withCoordinates([-178.5, 52])],
    ['a string depth', withCoordinates([-178.5, 52, '33'])],
  ])('fails a search page holding %s in one request', async (_label, entry) => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        Response.json({
          type: 'FeatureCollection',
          features: [makeFeature('us0', 5.1), entry],
          metadata: { generated: 1748736000000, count: 2 },
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    expect(
      await settle(makeService().searchEvents({ limit: 10 }, createMockContext())),
    ).toMatchObject(malformed);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['null properties', { ...raw(), properties: null }],
    ['a null geometry', withGeometry(null)],
  ])('fails an event lookup whose Feature has %s in one request', async (_label, feature) => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(() => Promise.resolve(Response.json(feature)));
    vi.stubGlobal('fetch', fetchMock);
    expect(await settle(makeService().getEvent('us1', createMockContext()))).toMatchObject(
      malformed,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the null depth USGS publishes on historical records', async () => {
    const feature = makeFeature('iscgem610325189', 7.4);
    feature.geometry.coordinates = [-178.5, 52.0, null];
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(geojsonResponse([feature])));
    const { events } = await makeService().searchEvents({ limit: 10 }, createMockContext());
    expect(events[0]).toMatchObject({ latitude: 52.0, longitude: -178.5, depth_km: null });
  });
});

describe('UsgsService.getEvent — finite-fault models and segments (issue #108)', () => {
  /** Project one event's detail from its trimmed live capture. */
  async function captureDetail(eventId: string) {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(fixture(`${eventId}.detail.json`))),
    );
    const { detail } = await makeService().getEvent(eventId, createMockContext());
    return detail;
  }

  /** Project an event carrying these `finite-fault` products, in this order. */
  async function faultDetail(products: Record<string, unknown>[]) {
    const feature = makeFeature('us1', 7.5);
    feature.properties.products = { 'finite-fault': products };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(feature)));
    const { detail } = await makeService().getEvent('us1', createMockContext());
    return detail?.finite_fault;
  }

  it('preserves segment positions for area alone, nonnumeric dimensions and zero dip', async () => {
    const properties = {
      segments: '3',
      'segment-1-dip': '0',
      'subfault-2-length': 'nan',
      'subfault-3-area': '24',
    };
    expect(await faultDetail([{ properties }])).toStrictEqual({ segments: [{ dip: 0 }, {}, {}] });
  });

  it.each([
    ['segment-1-strike', { strike: 30 }],
    ['segment-1-dip', { dip: 30 }],
    ['subfault-1-length', { length_km: 30 }],
    ['subfault-1-width', { width_km: 30 }],
    ['subfault-1-area', {}],
  ] as const)('ends at the last indexed field (%s)', async (key, segment) => {
    const properties = { segments: '4', [key]: '30' };
    expect(await faultDetail([{ properties }])).toStrictEqual({ segments: [segment] });
  });

  it('bounds sparse models independently and leaves interior gaps in place', async () => {
    const fault = await faultDetail([
      { properties: { segments: '4', 'segment-1-strike': '10', 'segment-3-dip': '30' } },
      {
        code: 'second',
        properties: { segments: '7', 'segment-1-dip': '45', 'segment-7-dip': '5' },
      },
      { code: 'third', properties: { segments: '2', 'subfault-3-area': '10', 'model-width': '4' } },
    ]);
    expect(fault).toStrictEqual({
      segments: [{ strike: 10 }, {}, { dip: 30 }],
      other_models: [
        { code: 'second', segments: [{ dip: 45 }] },
        { code: 'third', plane_width_km: 4 },
      ],
    });
  });

  it('omits segments without an in-range USGS field', async () => {
    const properties = {
      segments: '3',
      'segment-02-strike': '10',
      'segment-1-width': '12',
      'subfault-1-dip': '5',
      'model-width': '20',
    };
    expect(await faultDetail([{ properties }])).toStrictEqual({ plane_width_km: 20 });
    expect(await faultDetail([{ properties: { segments: '2' } }])).toBeUndefined();
    expect(await faultDetail([{ properties: null }])).toBeUndefined();
  });

  it('keeps a model that publishes only its update time to version_updated (nc72282711)', async () => {
    expect((await captureDetail('nc72282711'))?.finite_fault).toStrictEqual({
      version_updated: '2014-09-02T14:44:53.313Z',
    });
  });

  it('reports segment 1’s model plane and every segment, never a summed size (us6000t7zp)', async () => {
    expect((await captureDetail('us6000t7zp'))?.finite_fault).toStrictEqual({
      magnitude: 7.537073314948303,
      magnitude_type: 'Mw',
      max_slip_m: 1.8232,
      top_depth_km: 0.2153692649325265,
      review_status: 'reviewed',
      plane_length_km: 60,
      plane_width_km: 44,
      segments: [
        { strike: 81, dip: 78, length_km: 32.5391, width_km: 22.1413 },
        { strike: 86.1, dip: 78, length_km: 139.7005, width_km: 29.2753 },
      ],
      model_url:
        'https://earthquake.usgs.gov/product/finite-fault/us6000t7zp_1/us/1785187765755/FFM.geojson',
      version_updated: '2026-07-27T21:29:25.755Z',
    });
  });

  it('keeps three segments in USGS order beside a 55 × 33.6 km plane (us6000u18k)', async () => {
    const fault = (await captureDetail('us6000u18k'))?.finite_fault;
    expect(fault).toMatchObject({ plane_length_km: 55, plane_width_km: 33.6 });
    expect(fault?.segments).toStrictEqual([
      { strike: 295, dip: 60, length_km: 40.2535, width_km: 15.8694 },
      { strike: 275, dip: 60, length_km: 30.3908, width_km: 10.4684 },
      { strike: 295, dip: 60, length_km: 29.7304, width_km: 16.8376 },
    ]);
    expect(fault).not.toHaveProperty('other_models');
  });

  it('lists every further model in other_models, in USGS order (us6000slss)', async () => {
    expect((await captureDetail('us6000slss'))?.finite_fault).toStrictEqual({
      magnitude: 7.407,
      magnitude_type: 'Mw',
      max_slip_m: 1.0241,
      top_depth_km: 5.74,
      review_status: 'reviewed',
      plane_length_km: 103.125,
      plane_width_km: 108.2433,
      segments: [{ strike: 199.6996, dip: 58.609, length_km: 57.1476, width_km: 49.0934 }],
      model_url:
        'https://earthquake.usgs.gov/product/finite-fault/us6000slss_1/us/1775095832508/FFM.geojson',
      version_updated: '2026-04-02T02:10:32.508Z',
      other_models: [
        {
          code: 'us6000slss_2',
          magnitude: 7.4087,
          magnitude_type: 'Mw',
          max_slip_m: 1.1665,
          top_depth_km: 4.2454,
          review_status: 'reviewed',
          plane_length_km: 103.125,
          plane_width_km: 113.4375,
          segments: [{ strike: 11.5427, dip: 31.6506, length_km: 43.144, width_km: 62.7218 }],
          model_url:
            'https://earthquake.usgs.gov/product/finite-fault/us6000slss_2/us/1775095739998/FFM.geojson',
          version_updated: '2026-04-02T02:08:59.998Z',
        },
      ],
    });
  });

  it('uses each model’s own publication time to decide whether to include slip', async () => {
    const cutoff = Date.parse('2019-02-22T00:00:00Z');
    const properties = { 'maximum-slip': '0.8', 'model-top': '-0.4600' };
    expect(
      await faultDetail([
        { updateTime: cutoff - 1, properties },
        { updateTime: cutoff, properties: { 'maximum-slip': '0', 'model-top': '0' } },
        { updateTime: 1e20, properties },
        { properties },
        {
          updateTime: cutoff + 1,
          properties: {
            'maximum-slip': 'nan',
            'derived-magnitude': '7.0',
            'derived-magnitude-type': '  ',
            'model-top': 'Infinity',
            'review-status': '',
          },
        },
      ]),
    ).toStrictEqual({
      top_depth_km: -0.46,
      version_updated: '2019-02-21T23:59:59.999Z',
      other_models: [
        { max_slip_m: 0, top_depth_km: 0, version_updated: '2019-02-22T00:00:00.000Z' },
        { top_depth_km: -0.46 },
        { top_depth_km: -0.46 },
        { magnitude: 7, version_updated: '2019-02-22T00:00:00.001Z' },
      ],
    });
  });

  it('keeps an older-schema product as an other model with only what it publishes (us10004u1y)', async () => {
    const fault = await faultDetail([
      {
        code: 'us10004u1y_1',
        updateTime: 1543962613007,
        properties: {
          'model-length': '250.0000',
          'model-width': '45.0000',
          segments: '1',
          'segment-1-strike': '274.0000',
          'segment-1-dip': '84.0000',
          'subfault-1-length': '63.6167',
          'subfault-1-width': '25.4938',
        },
      },
      {
        code: 'us10004u1y',
        updateTime: 1486511353268,
        properties: {
          numsegments1: '1',
          numsegments2: '1',
          strike11: '274.0',
          strike12: '5.0',
          dip11: '84.0',
          dip12: '79.0',
        },
      },
      { code: 'us10004u1y_2', properties: { segments: '1', 'segment-1-strike': '5' } },
    ]);
    expect(fault).toStrictEqual({
      plane_length_km: 250,
      plane_width_km: 45,
      segments: [{ strike: 274, dip: 84, length_km: 63.6167, width_km: 25.4938 }],
      version_updated: '2018-12-04T22:30:13.007Z',
      other_models: [
        { code: 'us10004u1y', version_updated: '2017-02-07T23:49:13.268Z' },
        { code: 'us10004u1y_2', segments: [{ strike: 5 }] },
      ],
    });
  });

  it.each([
    [
      'a segment whose sizes are "nan" keeps its strike and dip (us6000exs5)',
      {
        segments: '1',
        'segment-1-strike': '173.0000',
        'segment-1-dip': '86.0000',
        'subfault-1-length': 'nan',
        'subfault-1-width': 'nan',
      },
      [{ strike: 173, dip: 86 }],
    ],
    [
      'a segment publishing no value keeps its place between the others',
      {
        segments: '3',
        'segment-1-strike': '10',
        'subfault-1-width': '4',
        'segment-3-dip': '30',
        'subfault-3-length': '7.5',
      },
      [{ strike: 10, width_km: 4 }, {}, { dip: 30, length_km: 7.5 }],
    ],
    [
      'values numbered past the published count are not segments',
      { segments: '1', 'segment-1-dip': '45', 'segment-2-dip': '50' },
      [{ dip: 45 }],
    ],
  ])('%s', async (_name, properties, segments) => {
    const fault = await faultDetail([{ properties: { 'model-length': '20', ...properties } }]);
    expect(fault).toStrictEqual({ plane_length_km: 20, segments });
  });

  it.each([
    ['absent', undefined],
    ['zero', '0'],
    ['fractional', '1.5'],
    ['negative', '-1'],
    ['not a number', 'nan'],
  ])('publishes no segments when the count is %s', async (_name, count) => {
    const fault = await faultDetail([
      {
        properties: {
          'model-width': '12',
          ...(count === undefined ? {} : { segments: count }),
          'segment-1-strike': '90',
          'subfault-1-length': '5',
        },
      },
    ]);
    expect(fault).toStrictEqual({ plane_width_km: 12 });
  });
});

describe('UsgsService — ShakeMap maxima stay the land-only summary values (issue #110)', () => {
  /** Normalize one event from its trimmed live capture. */
  async function capture(eventId: string) {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(fixture(`${eventId}.detail.json`))),
    );
    return await makeService().getEvent(eventId, createMockContext());
  }

  it('reports the land maxima, not the grid maxima offshore shaking exceeds (us7000pcdl)', async () => {
    // The capture also publishes maxmmi-grid 8.631, maxpga-grid 0.706, and maxpgv-grid 88.701.
    const { event, detail } = await capture('us7000pcdl');
    expect(event.mmi).toBe(4.949);
    expect(detail?.shakemap).toMatchObject({ max_mmi: 4.949, max_pga: 0.038, max_pgv: 6.062 });
  });

  it('reports no maxima when the land values are "nan", though the grid has some (us6000ud6h)', async () => {
    const { event, detail } = await capture('us6000ud6h');
    expect(event.mmi).toBeNull();
    expect(detail?.shakemap).toStrictEqual({
      code_version: '4.5.0',
      version: 6,
      version_updated: '2026-12-16T21:10:09.876Z',
      review_status: 'automatic',
      process_time: '2026-12-16T21:09:26.000Z',
      intensity_map_url:
        'https://earthquake.usgs.gov/product/shakemap/us6000ud6h/us/1797455409876/download/intensity.jpg',
    });
  });
});

describe('UsgsService.getEvent — sequence regions and links', () => {
  async function detail(products: object) {
    const event = makeFeature('us1', 6);
    const payload = { ...event, properties: { ...event.properties, products } };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(payload)));
    return (await makeService().getEvent('us1', createMockContext())).detail;
  }

  const circle = {
    'region-type': 'circle',
    'circle-latitude': '-90',
    'circle-longitude': '180',
    'circle-radiuskm': '20001.6',
  };

  it('reads only the first sequence and preserves bounds independently of a forecast', async () => {
    const properties = {
      ...circle,
      starttime: '2026-08-05T02:25:41.296-07:00',
      endtime: '2026-11-18T15:24:27.652Z',
      'sequence-type': 'sequence',
      'review-status': ' ',
    };
    expect(
      await detail({
        'event-sequence': [
          { properties, updateTime: Date.parse('2026-12-25T00:00:00Z') },
          { properties: { 'review-status': 'reviewed' } },
        ],
      }),
    ).toStrictEqual({
      sequence: {
        region: { latitude: -90, longitude: 180, radius_km: 20001.6 },
        start: '2026-08-05T09:25:41.296Z',
        end: '2026-11-18T15:24:27.652Z',
        type: 'sequence',
        version_updated: '2026-12-25T00:00:00.000Z',
      },
    });
  });

  it.each([
    ['region-type', 'rectangle'],
    ['circle-latitude', '90.1'],
    ['circle-longitude', '-180.1'],
    ['circle-radiuskm', '20001.61'],
    ['circle-radiuskm', '0'],
    ['circle-radiuskm', ''],
    ['circle-latitude', 'nan'],
    ['circle-longitude', undefined],
  ])('drops only the malformed circle for %s = %s', async (key, value) => {
    const properties = {
      ...circle,
      [key]: value,
      starttime: '2026-02-30T00:00:00Z',
      endtime: '2026-03-01T00:00:00Z',
    };
    expect(await detail({ 'event-sequence': [{ properties }] })).toStrictEqual({
      sequence: { end: '2026-03-01T00:00:00.000Z' },
    });
  });

  it('omits empty sequences and groups with no valid web links', async () => {
    const invalid = [
      '/realtime/product/a.jpg',
      'ftp://host',
      'javascript:void(0)',
      'https://',
      'https:host',
      'http://host/\n',
      'http://host/\r',
      'http://host/\0',
    ];
    const valid = { properties: { text: 'map', url: 'https://example.org/' } };
    expect(
      await detail({
        'event-sequence': [{ properties: { 'sequence-type': ' ', starttime: 'invalid' } }],
        'impact-link': invalid.map((url) => ({ properties: { text: 'test', url } })),
        'general-link': [{}, { properties: { text: ' ', url: 'https://example.org/' } }],
        'scitech-link': [valid],
      }),
    ).toBeUndefined();
    expect(await detail({ 'general-link': [valid] })).toStrictEqual({
      links: [{ text: 'map', url: 'https://example.org/' }],
    });
  });
});

describe('UsgsService.getEvent — notices and observed impact (issue #109)', () => {
  /** One lookup over a capture, recording every requested URL. */
  async function lookup(detail: object) {
    const fetchMock = vi.fn().mockResolvedValue(Response.json(detail));
    vi.stubGlobal('fetch', fetchMock);
    const result = await makeService().getEvent((detail as { id: string }).id, createMockContext());
    return { result, requests: fetchMock.mock.calls.length };
  }
  /** A detail capture, named by its fixture prefix. */
  const capture = (name: string) => JSON.parse(fixture(`${name}.detail.json`));

  it('projects the us6000t7zp notice and observed impact from the event lookup alone', async () => {
    const { result, requests } = await lookup(capture('us6000t7zp.text-products'));
    expect(requests).toBe(1);
    expect(Object.keys(result.detail ?? {})).toEqual(['origin', 'notices', 'observed_impact']);
    expect(result.detail?.notices).toEqual([
      {
        text: expect.stringMatching(
          /^The location of the mainshock was updated .* The true location uncertainty is likely greater than the calculated 6 km \(https:\/\/earthquake\.usgs\.gov\/earthquakes\/eventpage\/us6000t7zp\/origin\/detail\) because /,
        ),
        version_updated: '2026-07-28T19:02:38.148Z',
        review_status: 'Reviewed',
      },
    ]);
    expect(result.detail?.observed_impact).toEqual({
      text: expect.stringMatching(
        /^As of August 24, 2026, at least 6,500 people killed .*Martinique\.$/,
      ),
      version_updated: '2026-09-04T15:40:50.040Z',
    });
  });

  it('projects the us6000u18k observed impact, trimmed of its trailing line breaks', async () => {
    const detail = capture('us6000u18k');
    detail.properties.products['impact-text'] = JSON.parse(fixture('us6000u18k.impact-text.json'));
    const { result, requests } = await lookup(detail);
    expect(requests).toBe(1);
    expect(result.detail?.observed_impact?.text).toBe(
      'One person killed by a landslide at Macaracas, one killed at Panama City and another at Santiago de Veraguas. At least 27 people injured; 3,390 homes destroyed and 13,985 damaged; 700 public buildings, 18 roads and 12 bridges damaged; several landslides and power and water outages occurred throughout Panama. Thirty buildings damaged in the indigenous regions of Guna Yala and Ngabe-Bugle. Some houses and 800 m of road damaged in Antioquia, Colombia. Maximum intensity IX. A small tsunami inundated homes and destroyed agricultural land along the coast of Isla Canas.',
    );
    expect(result.detail).not.toHaveProperty('notices');
  });

  it('leaves both absent, without fetching, when the text sits only at a URL', async () => {
    const detail = capture('us6000t7zp.text-products');
    const products = detail.properties.products;
    for (const type of ['general-header', 'impact-text']) {
      const entry = products[type][0].contents[''];
      delete entry.bytes;
      entry.url = `https://earthquake.usgs.gov/product/${type}/us6000t7zp/us/1/text.html`;
    }
    const { result, requests } = await lookup(detail);
    expect(requests).toBe(1);
    expect(Object.keys(result.detail ?? {})).toEqual(['origin']);
  });
});

describe("UsgsService — USGS's mmi 0 placeholder is not an intensity (issue #63)", () => {
  /** us7000ttxz: USGS publishes `mmi: 0` because its ShakeMap's `maxmmi` is "nan". */
  const placeholderPage = fixture('us7000ttxz.search.json');
  const placeholder = (JSON.parse(placeholderPage) as { features: UsgsFeature[] })
    .features[0] as UsgsFeature;

  const impactLine = (event: unknown) =>
    formatEvent(EarthquakeEventSchema.parse(event)).find((line) => line.startsWith('**Impact:**'));

  it('reports a search record carrying mmi 0 as not reported', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(placeholderPage)));
    const { events } = await makeService().searchEvents({ limit: 10 }, createMockContext());
    expect(events[0]?.mmi).toBeNull();
    expect(impactLine(events[0])).toBe(
      '**Impact:** Significance: 630 | Not reported: DYFI felt reports, ShakeMap MMI on land, CDI',
    );
  });

  it('reports a feed record carrying mmi 0 as not reported', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(placeholderPage)));
    const { events } = await makeService().getFeed('significant', 'month', createMockContext());
    expect(events[0]?.mmi).toBeNull();
  });

  it('agrees with the ShakeMap detail on an event lookup', async () => {
    const event = {
      ...placeholder,
      properties: {
        ...placeholder.properties,
        // The ShakeMap product's maxima, verbatim from the event's detail record.
        products: {
          shakemap: [
            {
              properties: {
                maxmmi: 'nan',
                maxpga: 'nan',
                maxpgv: 'nan',
                'shakemap-code-version': '4.5.0',
              },
            },
          ],
        },
      },
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(event)));
    const result = await makeService().getEvent('us7000ttxz', createMockContext());
    expect(result.event.mmi).toBeNull();
    expect(result.detail?.shakemap).toStrictEqual({ code_version: '4.5.0' });
  });

  it.each([1, 3.4, 9.231, 12])('passes a nonzero mmi of %s through unchanged', async (mmi) => {
    const feature = { ...placeholder, properties: { ...placeholder.properties, mmi } };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(geojsonResponse([feature])));
    const { events } = await makeService().searchEvents({ limit: 10 }, createMockContext());
    expect(events[0]?.mmi).toBe(mmi);
    expect(impactLine(events[0])).toBe(
      `**Impact:** ShakeMap MMI on land: ${mmi} | Significance: 630 | Not reported: DYFI felt reports, CDI`,
    );
  });

  it('leaves an mmi USGS did not publish null', async () => {
    const feature = { ...placeholder, properties: { ...placeholder.properties, mmi: null } };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(geojsonResponse([feature])));
    const { events } = await makeService().searchEvents({ limit: 10 }, createMockContext());
    expect(events[0]?.mmi).toBeNull();
  });
});

describe('UsgsService.getVocabulary — the FDSN vocabulary behind a zero result (issue #66)', () => {
  const VOCABULARY_URL = 'https://earthquake.usgs.gov/fdsnws/event/1/application.json';
  const DAY_MS = 86_400_000;
  type Responder = (url: URL, init?: RequestInit) => Response | Promise<Response>;

  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * Answer the n-th request with the n-th responder (the last one repeats) and record every
   * URL requested. A responder that throws reads as a network failure to the code under
   * test, so each test asserts the recorded URLs rather than trusting the fake to complain.
   */
  function stubVocabulary(...responders: Responder[]) {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        urls.push(url.href);
        const responder = responders[urls.length - 1] ?? responders.at(-1);
        if (url.href !== VOCABULARY_URL || responder === undefined)
          throw new Error(`unexpected fetch ${url.href}`);
        return responder(url, init);
      }),
    );
    return urls;
  }
  const capture: Responder = () => new Response(fixture('application.json'));
  const status =
    (code: number, headers: Record<string, string> = {}): Responder =>
    () =>
      new Response(`Error ${code}`, { status: code, headers });
  const body =
    (text: string): Responder =>
    () =>
      new Response(text);
  /** Ample time left on the call's deadline. */
  const ample = () => Date.now() + 50_000;

  it('parses the three type lists USGS publishes, dropping the rest of the document', async () => {
    const urls = stubVocabulary(capture);
    const vocabulary = await makeService().getVocabulary(createMockContext(), ample());

    expect(urls).toEqual([VOCABULARY_URL]);
    expect(Object.keys(vocabulary ?? {})).toEqual(['eventtypes', 'magnitudetypes', 'producttypes']);
    expect(vocabulary?.eventtypes).toHaveLength(46);
    expect(vocabulary?.magnitudetypes).toHaveLength(41);
    expect(vocabulary?.producttypes).toHaveLength(61);
    expect(vocabulary?.eventtypes).toEqual(
      expect.arrayContaining(['quarry blast', 'quarry_blast']),
    );
    expect(vocabulary?.producttypes).toContain('moment-tensor');
  });

  it('keeps one parsed copy per service and refetches it after 24 hours', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.UTC(2026, 10, 4));
    const urls = stubVocabulary(capture);
    const service = makeService();

    const first = await service.getVocabulary(createMockContext(), ample());
    vi.setSystemTime(Date.now() + DAY_MS - 1);
    expect(await service.getVocabulary(createMockContext(), ample())).toBe(first);
    expect(urls).toHaveLength(1);

    vi.setSystemTime(Date.now() + 1);
    const refreshed = await service.getVocabulary(createMockContext(), ample());
    expect(refreshed).toEqual(first);
    expect(refreshed).not.toBe(first);
    expect(urls).toHaveLength(2);

    // Another service — another configured USGS_BASE_URL — holds its own copy.
    await makeService().getVocabulary(createMockContext(), ample());
    expect(urls).toHaveLength(3);
  });

  it('caches no failure: the next call fetches again', async () => {
    const urls = stubVocabulary(status(503), capture);
    const service = makeService();

    expect(await service.getVocabulary(createMockContext(), ample())).toBeUndefined();
    expect(await service.getVocabulary(createMockContext(), ample())).toBeDefined();
    expect(await service.getVocabulary(createMockContext(), ample())).toBeDefined();
    expect(urls).toEqual([VOCABULARY_URL, VOCABULARY_URL]);
  });

  it.each([
    ['404', status(404)],
    ['403', status(403)],
    ['429 with Retry-After', status(429, { 'Retry-After': '1' })],
    ['500', status(500)],
    ['501', status(501)],
    ['502', status(502)],
    ['503', status(503)],
    ['504', status(504)],
    ['an HTML page', body('<!DOCTYPE html><html><body>Rate limited</body></html>')],
    ['unparseable JSON', body('{"eventtypes": ["earthquake",')],
    ['a JSON array', body('[]')],
    ['JSON null', body('null')],
    ['no producttypes', body('{"eventtypes": [], "magnitudetypes": []}')],
    [
      'a string for a list',
      body('{"eventtypes": "earthquake", "magnitudetypes": [], "producttypes": []}'),
    ],
    ['a number in a list', body('{"eventtypes": [1], "magnitudetypes": [], "producttypes": []}')],
    [
      'a network error',
      () => {
        throw new TypeError('fetch failed');
      },
    ],
    [
      'a body dropped mid-stream',
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"eventtypes": ["earthquake",'));
              controller.error(new TypeError('terminated'));
            },
          }),
        ),
    ],
  ] satisfies [string, Responder][])(
    'answers %s with no vocabulary after one attempt',
    async (_label, responder) => {
      const urls = stubVocabulary(responder);
      const ctx = createMockContext();
      const warning = vi.spyOn(ctx.log, 'warning');

      expect(await makeService().getVocabulary(ctx, ample())).toBeUndefined();
      expect(urls).toEqual([VOCABULARY_URL]);
      expect(warning).toHaveBeenCalledOnce();
    },
  );

  /** Settle state of a promise, readable synchronously between timer advances. */
  function track<T>(promise: Promise<T>) {
    const state: { settled: boolean; value?: T } = { settled: false };
    void promise.then((value) => Object.assign(state, { settled: true, value }));
    return state;
  }

  it('gives up at REQUEST_TIMEOUT_MS when the deadline leaves more', async () => {
    vi.useFakeTimers();
    const urls = stubVocabulary(hang);
    const lookup = track(makeService().getVocabulary(createMockContext(), Date.now() + 50_000));

    await vi.advanceTimersByTimeAsync(4_999);
    expect(lookup.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(lookup).toEqual({ settled: true, value: undefined });
    expect(urls).toEqual([VOCABULARY_URL]);
  });

  it('gives up when the call deadline runs out before REQUEST_TIMEOUT_MS', async () => {
    vi.useFakeTimers();
    const urls = stubVocabulary(hang);
    const lookup = track(makeService().getVocabulary(createMockContext(), Date.now() + 1_200));

    await vi.advanceTimersByTimeAsync(1_199);
    expect(lookup.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(lookup).toEqual({ settled: true, value: undefined });
    expect(urls).toEqual([VOCABULARY_URL]);
  });

  it.each([0, -1])('skips the lookup when %s ms of the deadline remain', async (remainingMs) => {
    const urls = stubVocabulary(capture);
    expect(
      await makeService().getVocabulary(createMockContext(), Date.now() + remainingMs),
    ).toBeUndefined();
    expect(urls).toEqual([]);
  });

  it('propagates the caller cancelling while the lookup is in flight', async () => {
    const controller = new AbortController();
    const urls = stubVocabulary((url, init) => {
      controller.abort();
      return hang(url, init);
    }, capture);
    const service = makeService();

    const err = await service
      .getVocabulary(createMockContext({ signal: controller.signal }), ample())
      .catch((e: unknown) => e);
    expect(err).toMatchObject({
      code: JsonRpcErrorCode.RequestCancelled,
      message: expect.stringContaining('was aborted'),
    });
    // Nothing was cached: the next caller fetches.
    expect(await service.getVocabulary(createMockContext(), ample())).toBeDefined();
    expect(urls).toEqual([VOCABULARY_URL, VOCABULARY_URL]);
  });

  it("does not fail a concurrent first call when another caller's lookup is cancelled", async () => {
    const first = new AbortController();
    const secondInFlight = Promise.withResolvers<void>();
    const secondResponse = Promise.withResolvers<Response>();
    const urls = stubVocabulary(hang, () => {
      secondInFlight.resolve();
      return secondResponse.promise;
    });
    const service = makeService();

    const firstLookup = service
      .getVocabulary(createMockContext({ signal: first.signal }), ample())
      .catch((e: unknown) => e);
    const secondLookup = service.getVocabulary(createMockContext(), ample());
    await secondInFlight.promise;

    first.abort();
    expect(await firstLookup).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    secondResponse.resolve(new Response(fixture('application.json')));
    expect((await secondLookup)?.producttypes).toContain('moment-tensor');

    // The second caller's copy now serves everyone.
    expect(await service.getVocabulary(createMockContext(), ample())).toBeDefined();
    expect(urls).toEqual([VOCABULARY_URL, VOCABULARY_URL]);
  });
});

describe('UsgsService — timeout-expanding retries (issue #79)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function serviceWithTimeout(timeoutMs: number): UsgsService {
    return new UsgsService(
      {} as AppConfig,
      {} as StorageService,
      'https://earthquake.usgs.gov',
      timeoutMs,
    );
  }

  it.each([
    {
      name: 'getFeed',
      run: (svc: UsgsService) => svc.getFeed('all', 'day', createMockContext()),
      answer: () => geojsonResponse([makeFeature('us1', 5.2)]),
    },
    {
      name: 'searchEvents',
      run: (svc: UsgsService) => svc.searchEvents({ limit: 10 }, createMockContext()),
      answer: () => geojsonResponse([makeFeature('us1', 5.2)]),
    },
    {
      name: 'countEvents',
      run: (svc: UsgsService) => svc.countEvents({ minMagnitude: 4 }, createMockContext()),
      answer: () => Response.json({ count: 538651, maxAllowed: 20000 }),
    },
  ])(
    '$name expands attempt 2 to remainingMs after a local FetchTimeout',
    async ({ run, answer }) => {
      vi.useFakeTimers();
      const durations: number[] = [];
      let attempt = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn((_url: string, init?: RequestInit) => {
          attempt += 1;
          if (attempt === 1) return timedHang(durations, init);
          return delayedResponse(25_000, answer, init);
        }),
      );

      const pending = run(serviceWithTimeout(10_000));
      await vi.runAllTimersAsync();
      const result = await pending;

      expect(attempt).toBe(2);
      expect(durations).toEqual([10_000]);
      expect(result).toBeDefined();
    },
  );

  it('expands attempt 2 after a mid-body stream FetchTimeout', async () => {
    vi.useFakeTimers();
    let attempt = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        attempt += 1;
        if (attempt === 1) {
          return Promise.resolve(
            new Response(
              new ReadableStream({
                start(controller) {
                  controller.enqueue(new TextEncoder().encode('{"type":"FeatureCollection",'));
                  init?.signal?.addEventListener(
                    'abort',
                    () => controller.error(init.signal?.reason),
                    {
                      once: true,
                    },
                  );
                },
              }),
              { status: 200 },
            ),
          );
        }
        return delayedResponse(25_000, () => geojsonResponse([makeFeature('us1', 6.1)]), init);
      }),
    );

    const pending = serviceWithTimeout(10_000).searchEvents({ limit: 10 }, createMockContext());
    await vi.runAllTimersAsync();
    const result = await pending;

    expect(attempt).toBe(2);
    expect(result.events[0]?.id).toBe('us1');
  });

  it.each([
    ['HTTP 504', () => Promise.resolve(new Response('Gateway Timeout', { status: 504 }))],
    ['HTTP 503', () => Promise.resolve(new Response('Service Unavailable', { status: 503 }))],
    ['HTTP 408', () => Promise.resolve(new Response('Request Timeout', { status: 408 }))],
    ['HTTP 425', () => Promise.resolve(new Response('Too Early', { status: 425 }))],
    ['HTTP 429', () => Promise.resolve(new Response('Too Many Requests', { status: 429 }))],
    ['HTML body', () => Promise.resolve(new Response('<!DOCTYPE html><html>busy</html>'))],
    [
      'dropped connection',
      () =>
        Promise.resolve(
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('{"type":'));
                controller.error(new TypeError('terminated'));
              },
            }),
          ),
        ),
    ],
    ['network error', () => Promise.reject(new TypeError('fetch failed'))],
  ])('keeps the per-attempt cap on retry after %s', async (_label, firstFailure) => {
    vi.useFakeTimers();
    const hungDurations: number[] = [];
    let attempt = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        attempt += 1;
        if (attempt === 1) return firstFailure();
        if (attempt === 2) return timedHang(hungDurations, init);
        return Promise.resolve(geojsonResponse([makeFeature('us1', 5)]));
      }),
    );

    const pending = serviceWithTimeout(10_000).searchEvents({ limit: 10 }, createMockContext());
    await vi.runAllTimersAsync();
    const result = await pending;

    expect(attempt).toBe(3);
    // Attempt 2 followed a non-FetchTimeout failure, so it stayed capped at 10,000 ms.
    expect(hungDurations).toEqual([10_000]);
    expect(result.count).toBe(1);
  });

  it.each([
    ['HTTP 504', () => Promise.resolve(new Response('Gateway Timeout', { status: 504 }))],
    ['HTTP 503', () => Promise.resolve(new Response('Service Unavailable', { status: 503 }))],
  ])(
    'resets timeout expansion when %s follows an earlier FetchTimeout, then re-expands on a later timeout',
    async (_label, secondFailure) => {
      vi.useFakeTimers();
      const hungDurations: number[] = [];
      let attempt = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn((_url: string, init?: RequestInit) => {
          attempt += 1;
          if (attempt === 1) return timedHang(hungDurations, init);
          if (attempt === 2) return secondFailure();
          if (attempt === 3) return timedHang(hungDurations, init);
          return delayedResponse(18_000, () => geojsonResponse([makeFeature('us1', 7.2)]), init);
        }),
      );

      const pending = serviceWithTimeout(10_000).searchEvents({ limit: 10 }, createMockContext());
      await vi.runAllTimersAsync();
      const result = await pending;

      expect(attempt).toBe(4);
      // Both attempt 1 and attempt 3 (after 504/503 reset) capped at 10,000 ms; attempt 4 expanded and succeeded at 18,000 ms.
      expect(hungDurations).toEqual([10_000, 10_000]);
      expect(result.events[0]?.id).toBe('us1');
    },
  );

  it('finishes a permanently hung upstream in 2 attempts at CALL_DEADLINE_MS under default 10s timeout', async () => {
    vi.useFakeTimers();
    const started = Date.now();
    const durations: number[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => timedHang(durations, init)),
    );

    const pending = serviceWithTimeout(10_000)
      .searchEvents({ limit: 10 }, createMockContext())
      .catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    const err = await pending;

    expect(Date.now() - started).toBeLessThanOrEqual(CALL_DEADLINE_MS);
    expect(durations).toHaveLength(2);
    expect(durations[0]).toBe(10_000);
    expect(durations[1]).toBeGreaterThan(35_000);
    expect(err).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      data: {
        reason: 'retry_deadline_exceeded',
        deadlineMs: CALL_DEADLINE_MS,
        retryAttempts: 2,
      },
    });
  });

  it.each([50_000, 60_000])(
    'expires in 1 attempt at CALL_DEADLINE_MS when REQUEST_TIMEOUT_MS (%s) >= deadlineMs',
    async (timeoutMs) => {
      vi.useFakeTimers();
      const started = Date.now();
      const durations: number[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn((_url: string, init?: RequestInit) => timedHang(durations, init)),
      );

      const pending = serviceWithTimeout(timeoutMs)
        .searchEvents({ limit: 10 }, createMockContext())
        .catch((e: unknown) => e);
      await vi.runAllTimersAsync();
      const err = await pending;

      expect(Date.now() - started).toBeLessThanOrEqual(CALL_DEADLINE_MS);
      expect(durations).toEqual([CALL_DEADLINE_MS]);
      expect(err).toMatchObject({
        code: JsonRpcErrorCode.Timeout,
        data: {
          reason: 'retry_deadline_exceeded',
          deadlineMs: CALL_DEADLINE_MS,
          retryAttempts: 1,
        },
      });
    },
  );

  it('degrades the follow-up count to countUnavailable when little deadline remains after a slow search retry', async () => {
    vi.useFakeTimers();
    const started = Date.now();
    let searchAttempts = 0;
    let countAttempts = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.pathname.endsWith('/count')) {
          countAttempts += 1;
          return hang(url, init);
        }
        searchAttempts += 1;
        if (searchAttempts === 1) return hang(url, init);
        return delayedResponse(
          35_000,
          () => geojsonResponse([makeFeature('us1', 9.5), makeFeature('us2', 9.2)]),
          init,
        );
      }),
    );

    const pending = serviceWithTimeout(10_000).searchEvents({ limit: 2 }, createMockContext());
    await vi.runAllTimersAsync();
    const result = await pending;

    expect(Date.now() - started).toBeLessThanOrEqual(CALL_DEADLINE_MS);
    expect(searchAttempts).toBe(2);
    expect(countAttempts).toBe(1);
    expect(result.count).toBe(2);
    expect(result.totalCount).toBeUndefined();
    expect(result.countUnavailable).toBe(true);
  });

  it('keeps single-event getEvent capped at REQUEST_TIMEOUT_MS across retries (non-goal)', async () => {
    vi.useFakeTimers();
    const durations: number[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => timedHang(durations, init)),
    );

    const pending = serviceWithTimeout(10_000)
      .getEvent('us1', createMockContext())
      .catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    await pending;

    // Attempt 1..3 each time out at 10s, attempt 4 is capped by the remaining ~13s of the 50s deadline.
    expect(durations.slice(0, 3)).toEqual([10_000, 10_000, 10_000]);
  });
});

describe('UsgsService.getEvent — losspager version_updated and alias superseded lookup (issue #86)', () => {
  it('emits detail.losspager.version_updated when updateTime is finite and omits it when absent', async () => {
    const withTime = makeFeature('us1', 7.0);
    withTime.properties.products = {
      losspager: [{ updateTime: 1786368203447, properties: { alertlevel: 'orange' } }],
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(withTime)));
    const resWith = await makeService().getEvent('us1', createMockContext());
    expect(resWith.detail?.losspager).toEqual({
      alert_level: 'orange',
      version_updated: '2026-08-10T13:23:23.447Z',
    });

    const withoutTime = makeFeature('us2', 7.0);
    withoutTime.properties.products = {
      losspager: [{ properties: { alertlevel: 'orange' } }],
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(withoutTime)));
    const resWithout = await makeService().getEvent('us2', createMockContext());
    expect(resWithout.detail?.losspager).toEqual({ alert_level: 'orange' });
    expect(resWithout.detail?.losspager).not.toHaveProperty('version_updated');
  });

  it('fetches includesuperseded=true using the resolved canonical event ID when looked up by an alias', async () => {
    const requestedUrls: string[] = [];
    const base = makeFeature('ci38457511', 7.1);
    base.properties.ids = ',ci38457511,us70004bn0,';
    base.properties.products = {
      losspager: [
        { updateTime: 1562429005114, status: 'UPDATE', properties: { alertlevel: 'yellow' } },
      ],
    };
    const superseded = structuredClone(base);
    superseded.properties.products = {
      losspager: [
        { updateTime: 1562429005114, status: 'UPDATE', properties: { alertlevel: 'yellow' } },
        { updateTime: 1562384214984, status: 'UPDATE', properties: { alertlevel: 'pending' } },
        { updateTime: 1562384509487, status: 'UPDATE', properties: { alertlevel: 'red' } },
      ],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const href = input instanceof Request ? input.url : String(input);
        requestedUrls.push(href);
        const url = new URL(href);
        return Response.json(
          url.searchParams.get('includesuperseded') === 'true' ? superseded : base,
        );
      }),
    );

    const res = await makeService().getEvent('us70004bn0', createMockContext(), ['pager'], 'all');
    expect(requestedUrls).toEqual([
      'https://earthquake.usgs.gov/fdsnws/event/1/query?eventid=us70004bn0&format=geojson',
      'https://earthquake.usgs.gov/fdsnws/event/1/query?eventid=ci38457511&format=geojson&includesuperseded=true',
    ]);
    expect(res.pager_versions).toEqual([
      { version_updated: '2019-07-06T03:36:54.984Z', alert_level: 'pending' },
      { version_updated: '2019-07-06T03:41:49.487Z', alert_level: 'red' },
      { version_updated: '2019-07-06T16:03:25.114Z', alert_level: 'yellow' },
    ]);
  });
});

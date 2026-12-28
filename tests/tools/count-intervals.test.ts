/**
 * @fileoverview Calendar counts through both FDSN adapters and the tool contract.
 * @module tests/tools/count-intervals.test
 */

import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { earthquakeCountEvents } from '@/mcp-server/tools/definitions/earthquake-count-events.tool.js';
import { initEmscService } from '@/services/emsc/emsc-service.js';
import { initUsgsService } from '@/services/usgs/usgs-service.js';
import { delayedResponse, hang } from '../helpers/usgs-fetch-stub.js';

const header =
  '#EventID|Time|Latitude|Longitude|Depth/km|Author|Catalog|Contributor|ContributorID|MagType|Magnitude|MagAuthor|EventLocationName';
function catalog(times: string[]) {
  return [
    header,
    ...times.map((time, i) => `id${i}|${time}|42|-122|5|us|us|us|id${i}|ml|3|us|Test`),
    '',
  ].join('\r\n');
}

function serve(count: number, series: () => Response) {
  const urls: URL[] = [];
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(input);
    urls.push(url);
    return url.pathname.endsWith('/count') ? Response.json({ count, maxAllowed: 20000 }) : series();
  });
  return urls;
}

const query = {
  start_time: '2024-02-28T12:00:00Z',
  end_time: '2024-03-02',
  interval: 'day',
} as const;

beforeEach(() => {
  initUsgsService({} as AppConfig, {} as StorageService, 'https://usgs.test', 5000);
  initEmscService({} as AppConfig, {} as StorageService, 'https://emsc.test', 5000);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe.each(['usgs', 'emsc'] as const)('%s UTC intervals', (source) => {
  it('keeps plain counts on one request', async () => {
    const urls = serve(17, () => Response.error());
    const r = await runToolContract(earthquakeCountEvents, {
      source,
      start_time: '2024',
      end_time: '2025',
    });
    expect(r.structuredContent).toMatchObject({ count: 17, source });
    expect(r.structuredContent).not.toHaveProperty('buckets');
    expect(urls).toHaveLength(1);
  });

  it('uses complete rows despite catalog drift, maps midnight once and fills empty periods', async () => {
    const times =
      source === 'usgs'
        ? ['2024-02-28T23:59:59.999', '2024-02-29T00:00:00.000', '2024-02-29T01:00:01.009']
        : ['2024-02-28T23:59:59.99Z', '2024-02-29T00:00:00Z', '2024-02-29T01:00:01.0Z'];
    const urls = serve(2, () => new Response(catalog(times)));
    const r = await runToolContract(earthquakeCountEvents, {
      ...query,
      source,
      min_magnitude: 2,
      latitude: 42,
      longitude: -122,
      radius_km: 111.2,
      updated_after: '2024-02',
      min_felt: 1,
    });
    expect(r.structuredContent).toMatchObject({
      source,
      count: 3,
      exceeds_limit: false,
      max_allowed: source === 'usgs' ? 20000 : null,
      queryEcho: { interval: 'day', updated_after: '2024-02-01T00:00:00' },
      buckets: [
        { start: '2024-02-28T00:00:00.000Z', count: 1 },
        { start: '2024-02-29T00:00:00.000Z', count: 2 },
        { start: '2024-03-01T00:00:00.000Z', count: 0 },
      ],
    });
    const text = JSON.stringify(r.content);
    expect(text).toContain('interval=day');
    expect(text).toContain('| 2024-02-29T00:00:00.000Z | 2 |');
    expect(text).toContain('| 2024-03-01T00:00:00.000Z | 0 |');
    if (source === 'emsc')
      expect(r.structuredContent).toHaveProperty('ignoredFilters', ['min_felt']);
    expect(urls.map((u) => u.pathname)).toEqual(['/fdsnws/event/1/count', '/fdsnws/event/1/query']);
    const first = urls[0]!.searchParams;
    const rows = urls[1]!.searchParams;
    expect(first.has('interval')).toBe(false);
    expect(rows.get('format')).toBe('text');
    expect(rows.get('orderby')).toBe('time-asc');
    expect(rows.get('limit')).toBe('20000');
    for (const k of ['format', 'limit', 'orderby']) {
      first.delete(k);
      rows.delete(k);
    }
    expect([...rows]).toEqual([...first]);
  });

  it('pins the implicit end across both reads', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-31T12:00:00Z'));
    const urls = serve(0, () =>
      source === 'emsc' ? new Response(null, { status: 204 }) : new Response(`${header}\n`),
    );
    const r = await runToolContract(earthquakeCountEvents, { source, interval: 'month' });
    expect(r.structuredContent).toMatchObject({
      count: 0,
      queryEcho: { start_time: '2026-01-01T12:00:00.000Z', end_time: '2026-01-31T12:00:00.000Z' },
      buckets: [{ start: '2026-01-01T00:00:00.000Z', count: 0 }],
    });
    expect(urls.map((u) => u.searchParams.get('endtime'))).toEqual([
      '2026-01-31T12:00:00.000Z',
      '2026-01-31T12:00:00.000Z',
    ]);
  });

  it.each([
    '',
    'garbage',
    `${header}\ntruncated`,
    catalog(['2024-02-31T12:00:00']),
    catalog(['2025-01-01T00:00:00']),
    catalog(['2024-02-29T12:00:00', '2024-03-01T12:00:00']).replace('id1|', 'id0|'),
    catalog(['2024-03-02T00:00:00.000001Z']),
  ])('keeps the total but flags an unusable series %#', async (body) => {
    serve(7, () => new Response(body));
    const r = await runToolContract(earthquakeCountEvents, { ...query, source });
    expect(r.structuredContent).toMatchObject({
      count: 7,
      notice: expect.stringContaining('buckets'),
    });
    expect(r.structuredContent).not.toHaveProperty('buckets');
    expect(JSON.stringify(r.content)).toContain('buckets');
  });
  it('refuses a partial text response even when every delivered row parses', async () => {
    serve(7, () => new Response(catalog(['2024-02-29T01:12:13Z']), { status: 206 }));
    const r = await runToolContract(earthquakeCountEvents, { ...query, source });
    expect(r.structuredContent).toMatchObject({
      count: 7,
      notice: expect.stringContaining('buckets'),
    });
    expect(r.structuredContent).not.toHaveProperty('buckets');
  });

  it('does not turn a rejected row request into a failed count', async () => {
    serve(4, () => new Response('unavailable', { status: 403 }));
    const r = await runToolContract(earthquakeCountEvents, { ...query, source });
    expect(r.structuredContent).toMatchObject({
      count: 4,
      notice: expect.stringContaining('buckets'),
    });
    expect(r.structuredContent).not.toHaveProperty('nextStart');
  });
  it('cancels during the text read without returning a partial count or retrying', async () => {
    const controller = new AbortController();
    const requests = vi.fn(async (url: string, init?: RequestInit) => {
      if (new URL(url).pathname.endsWith('/count')) return Response.json({ count: 3 });
      controller.abort();
      return hang(url, init);
    });
    vi.stubGlobal('fetch', requests);
    const ctx = createMockContext({
      signal: controller.signal,
      errors: earthquakeCountEvents.errors,
    });
    await expect(
      earthquakeCountEvents.handler(earthquakeCountEvents.input.parse({ ...query, source }), ctx),
    ).rejects.toThrow();
    expect(requests).toHaveBeenCalledTimes(2);
  });

  it('keeps the total when the series runs out of the count’s remaining budget', async () => {
    vi.useFakeTimers();
    const started = Date.now();
    const requests = vi.fn(async (url: string, init?: RequestInit) => {
      if (new URL(url).pathname.endsWith('/count'))
        return delayedResponse(4000, () => Response.json({ count: 3 }), init);
      return hang(url, init);
    });
    vi.stubGlobal('fetch', requests);
    const pending = runToolContract(earthquakeCountEvents, { ...query, source });
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(result.structuredContent).toMatchObject({
      count: 3,
      notice: expect.stringContaining('buckets'),
    });
    expect(result.structuredContent).not.toHaveProperty('buckets');
    expect(requests).toHaveBeenCalledTimes(3);
    expect(Date.now() - started).toBeLessThanOrEqual(50_000);
  });

  it('preserves the initial count if a catalog update fills the row page', async () => {
    serve(
      19_998,
      () => new Response(catalog(Array.from({ length: 20_000 }, () => '2024-02-28T12:01:00Z'))),
    );
    const result = await runToolContract(earthquakeCountEvents, { ...query, source });
    expect(result.structuredContent).toMatchObject({
      count: 19_998,
      notice: expect.stringContaining('20,000'),
    });
    expect(result.structuredContent).not.toHaveProperty('buckets');
  });
  it.each([19999, 20000, 20001, 45000])(
    'checks completeness before paging %i matches',
    async (count) => {
      const urls = serve(
        count,
        () =>
          new Response(catalog(Array.from({ length: count }, () => '2024-02-29T01:02:03.400Z'))),
      );
      const r = await runToolContract(earthquakeCountEvents, { ...query, source });
      expect(r.structuredContent).toMatchObject({ count, exceeds_limit: count > 20000 });
      expect(urls).toHaveLength(count > 20000 ? 1 : 2);
      if (count === 19999) expect(r.structuredContent).toHaveProperty('buckets.1.count', 19999);
      else {
        expect(r.structuredContent).not.toHaveProperty('buckets');
        expect(r.structuredContent).not.toHaveProperty('nextStart');
        for (const surface of [r.structuredContent, r.content])
          expect(JSON.stringify(surface)).toContain('min_magnitude');
      }
    },
  );
});

it.each([
  ['2026-01-01T00:03:05.119755Z', '2026-01-01T00:03:06Z'],
  ['2026-01-01', '2026-01-01T00:03:05.1197540Z'],
  ['2026-01-01', '2026-01-01T00:03:05.119753Z'],
  ['2025-12-31', '2026-01-01'],
])('discards EMSC origins outside [%s, %s)', async (start_time, end_time) => {
  const time = end_time === '2026-01-01' ? '2026-01-01T00:00:00Z' : '2026-01-01T00:03:05.119754Z';
  serve(7, () => new Response(catalog([time])));
  const r = await runToolContract(earthquakeCountEvents, {
    source: 'emsc',
    interval: 'day',
    start_time,
    end_time,
  });
  expect(r.structuredContent).toMatchObject({
    count: 7,
    notice: expect.stringContaining('buckets'),
  });
  expect(r.structuredContent).not.toHaveProperty('buckets');
  expect(JSON.stringify(r.content)).toContain('could not be verified');
});

it('counts distinct IDs at the inclusive start of a one-microsecond EMSC window', async () => {
  serve(
    7,
    () => new Response(catalog(['2026-01-01T00:03:05.119754Z', '2026-01-01T00:03:05.1197540Z'])),
  );
  const r = await runToolContract(earthquakeCountEvents, {
    source: 'emsc',
    interval: 'day',
    start_time: '2025-12-31T16:03:05.119754-08:00',
    end_time: '2026-01-01T00:03:05.119755Z',
  });
  expect(r.structuredContent).toMatchObject({
    count: 2,
    buckets: [{ start: '2026-01-01T00:00:00.000Z', count: 2 }],
  });
  expect(JSON.stringify(r.content)).toContain('| 2026-01-01T00:00:00.000Z | 2 |');
});
it('assigns a USGS match at the inclusive end to the last month with no extra period', async () => {
  serve(1, () => new Response(catalog(['2025-01-01T00:00:00.000'])));
  const r = await runToolContract(earthquakeCountEvents, {
    start_time: '2024-11-30T18:00:00-0800',
    end_time: '2025',
    interval: 'month',
  });
  expect(r.structuredContent).toHaveProperty('buckets', [
    { start: '2024-12-01T00:00:00.000Z', count: 1 },
  ]);
});
it('keeps the period containing a single instant and a submillisecond EMSC tail', async () => {
  serve(1, () => new Response(catalog(['2025-01-01T00:00:00Z'])));
  const r = await runToolContract(earthquakeCountEvents, {
    start_time: '2025',
    end_time: '2025',
    interval: 'year',
  });
  expect(r.structuredContent).toHaveProperty('buckets', [
    { start: '2025-01-01T00:00:00.000Z', count: 1 },
  ]);
  const e = await runToolContract(earthquakeCountEvents, {
    source: 'emsc',
    start_time: '2024-12-31',
    end_time: '2025-01-01T00:00:00.00001Z',
    interval: 'year',
  });
  expect(e.structuredContent).toHaveProperty('buckets', [
    { start: '2024-01-01T00:00:00.000Z', count: 0 },
    { start: '2025-01-01T00:00:00.000Z', count: 1 },
  ]);
});
it('continues at a UTC boundary with no repeated row', async () => {
  const end_time = '2025-01-02';
  serve(2, () => new Response(catalog(['2024-12-31T23:59:59', '2025-01-01T00:00:00'])));
  const first = await runToolContract(earthquakeCountEvents, {
    interval: 'day',
    start_time: '2024',
    end_time,
  });
  expect(first.structuredContent).toMatchObject({
    count: 2,
    nextStart: '2025-01-01T00:00:00.000Z',
    buckets: expect.any(Array),
  });
  expect(first.structuredContent).toHaveProperty('buckets.length', 366);
  expect(first.structuredContent).toHaveProperty('buckets.365.count', 1);
  expect(JSON.stringify(first.content)).toContain('2025-01-01T00:00:00.000Z');
  serve(1, () => new Response(catalog(['2025-01-01T00:00:00'])));
  const second = await runToolContract(earthquakeCountEvents, {
    interval: 'day',
    start_time: '2025-01-01T00:00:00.000Z',
    end_time,
  });
  expect(second.structuredContent).toHaveProperty('buckets', [
    { start: '2025-01-01T00:00:00.000Z', count: 1 },
  ]);
  expect(second.structuredContent).not.toHaveProperty('nextStart');
});
it('rejects unsupported intervals before I/O', async () => {
  const urls = serve(1, () => Response.error());
  const form: Record<string, string> = { interval: 'week' };
  const result = await runToolContract(earthquakeCountEvents, form);
  expect(result.isError).toBe(true);
  expect(urls).toHaveLength(0);
});

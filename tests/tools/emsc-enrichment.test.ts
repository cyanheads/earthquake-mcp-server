/**
 * @fileoverview EMSC event and page enrichment through the real FDSN client and tool renderers.
 * @module tests/tools/emsc-enrichment.test
 */

import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import {
  createInMemoryStorage,
  createMockContext,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { earthquakeEventResource } from '@/mcp-server/resources/definitions/earthquake-event.resource.js';
import { earthquakeGetEvent } from '@/mcp-server/tools/definitions/earthquake-get-event.tool.js';
import { earthquakeSearchEvents } from '@/mcp-server/tools/definitions/earthquake-search-events.tool.js';
import { initEmscService } from '@/services/emsc/emsc-service.js';
import { delayedResponse, emscFixture, hang } from '../helpers/usgs-fetch-stub.js';

const base = 'https://catalog.test/mirror';
const event_id = '20190706_0000043';
const event = () => new Response(emscFixture(`${event_id}.json`));
const resourceLookup = () =>
  earthquakeEventResource.handler(
    { event_id },
    createMockContext({ errors: earthquakeEventResource.errors }),
  );
const noReports = () => new Response(null, { status: 204 });
const report = (id: string, count: number) => ({
  type: 'Feature',
  properties: { eventid: `quakeml:eu.emsc/event/${id}`, feltreportCount: count },
});
const reports = (...features: ReturnType<typeof report>[]) =>
  Response.json({
    type: 'FeatureCollection',
    metadata: { count: features.length },
    features,
  });
function stub(answer: (url: URL) => Response | Promise<Response>) {
  const urls: URL[] = [];
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(input);
    urls.push(url);
    return answer(url);
  });
  return urls;
}

beforeEach(() => initEmscService({} as AppConfig, createInMemoryStorage(), base, 10000));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('EMSC lookup', () => {
  it('checks event identity before every optional lookup and keeps not_found recovery', async () => {
    const urls = stub(event);
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: '19980101_0000021',
      include: ['moment_tensors'],
    });
    expect(urls).toHaveLength(1);
    expect(result.structuredContent).toMatchObject({ error: { data: { reason: 'not_found' } } });
    expect(JSON.stringify(result.content)).toContain('Verify the event ID');
  });
  it('renders a listed zero separately from DYFI and preserves the event in resource JSON', async () => {
    const urls = stub((url) =>
      url.pathname.endsWith('/query') ? event() : reports(report(event_id, 0)),
    );
    const result = await runToolContract(earthquakeGetEvent, { event_id });
    expect(result.structuredContent).toMatchObject({
      event: { id: event_id, felt: null, emsc_felt_reports: 0 },
    });
    expect(result.structuredContent).not.toHaveProperty('feltReportsUnavailable');
    expect(result.structuredContent).not.toHaveProperty('unavailable_includes');
    expect(JSON.stringify(result.content)).toContain('EMSC-CSEM felt reports: 0');
    const resource = await resourceLookup();
    expect(resource).toEqual(result.structuredContent);
    expect(urls.map((url) => url.href)).toEqual([
      `${base}/fdsnws/event/1/query?eventid=${event_id}&format=json`,
      `${base}/testimonies-ws/api/search?eventid=${event_id}`,
      `${base}/fdsnws/event/1/query?eventid=${event_id}&format=json`,
      `${base}/testimonies-ws/api/search?eventid=${event_id}`,
    ]);
  });
  it('distinguishes a missing tensor from groups the server does not read', async () => {
    const urls = stub((url) =>
      url.pathname.endsWith('/query')
        ? event()
        : url.pathname.includes('mtws')
          ? Response.json({})
          : noReports(),
    );
    const result = await runToolContract(earthquakeGetEvent, {
      event_id,
      include: [
        'shake_alert',
        'city_shaking',
        'summary',
        'dyfi_places',
        'pager',
        'aftershock_forecast',
        'moment_tensors',
        'arrivals',
        'origins',
        'magnitudes',
        'moment_tensors',
      ],
      pager_version: 'all',
      forecast_version: 'first',
    });
    expect(result.structuredContent).not.toHaveProperty('feltReportsUnavailable');
    expect(result.structuredContent).not.toHaveProperty('event.emsc_felt_reports');
    expect(result.structuredContent).toMatchObject({
      unavailable_includes: [
        { group: 'origins', reason: 'not_read_from_source' },
        { group: 'magnitudes', reason: 'not_read_from_source' },
        { group: 'moment_tensors', reason: 'not_published' },
        { group: 'arrivals', reason: 'not_read_from_source' },
        { group: 'aftershock_forecast', reason: 'not_published' },
        { group: 'pager', reason: 'not_published' },
        { group: 'dyfi_places', reason: 'not_published' },
        { group: 'summary', reason: 'not_published' },
        { group: 'city_shaking', reason: 'not_published' },
        { group: 'shake_alert', reason: 'not_published' },
      ],
    });
    expect(JSON.stringify(result.content)).toContain('origins: not_read_from_source');
    expect(urls.filter((url) => url.pathname.includes('mtws')).map((url) => url.href)).toEqual([
      `${base}/mtws/api/search?format=json&eventid=${event_id}`,
    ]);
  });
  it('moves the preferred row first, preserves sparse solutions and survives an unrelated report failure', async () => {
    const rows = [
      {
        ev_unid: event_id,
        mt_id: 1,
        mt_source_catalog: 'OCA',
        mt_preferred: false,
        mt_strike_1: 95,
        mt_dip_1: 70,
        mt_rake_1: 0,
        mt_m0_exp: 20,
      },
      {
        ev_unid: event_id,
        mt_id: 2,
        mt_source_catalog: 'GCMT',
        mt_preferred: true,
        mt_mw: 7.5,
        mt_per_dc: 85.31,
        mt_m0: 2.38,
        mt_m0_exp: 20,
        mt_depth: 12,
        mt_dip_2: 50,
        mt_strike_2: 354,
      },
      {
        ev_unid: event_id,
        mt_id: 3,
        mt_source_catalog: 'NEIC',
        mt_preferred: false,
        mt_per_dc: 96.45,
        mt_m0: 2.12,
        mt_m0_exp: 20,
        mt_strike_2: 86,
        mt_dip_2: 74,
        mt_rake_2: -176,
      },
    ];
    stub((url) =>
      url.pathname.endsWith('/query')
        ? event()
        : url.pathname.includes('mtws')
          ? Response.json(rows)
          : new Response(null, { status: 404 }),
    );
    const result = await runToolContract(earthquakeGetEvent, {
      event_id,
      include: ['moment_tensors'],
    });
    expect(result.structuredContent).toMatchObject({
      feltReportsUnavailable: true,
      event: { id: event_id },
    });
    expect(result.structuredContent).not.toHaveProperty('detail');
    expect(result.structuredContent).toHaveProperty('moment_tensors', [
      {
        is_preferred: true,
        code: '2',
        source: 'GCMT',
        magnitude: 7.5,
        magnitude_type: 'Mw',
        percent_double_couple: 0.8531,
        scalar_moment_nm: 2.38e20,
        derived_depth_km: 12,
      },
      {
        is_preferred: false,
        code: '1',
        source: 'OCA',
        nodal_plane_1: { strike: 95, dip: 70, rake: 0 },
      },
      {
        is_preferred: false,
        code: '3',
        source: 'NEIC',
        percent_double_couple: 0.9645,
        scalar_moment_nm: 2.12e20,
        nodal_plane_2: { strike: 86, dip: 74, rake: -176 },
      },
    ]);
    const text = JSON.stringify(result.content);
    expect(text).toContain('EMSC-CSEM felt reports unavailable');
    for (const token of [
      'GCMT',
      'preferred',
      'OCA',
      'NEIC',
      '0.9645',
      '212000000000000000000',
      '12 km',
      '-176',
    ])
      expect(text).toContain(token);
    const resource = await resourceLookup();
    expect(resource).toMatchObject({ event: { id: event_id }, feltReportsUnavailable: true });
    expect(resource).not.toHaveProperty('moment_tensors');
  });
  it.each(['tool', 'resource'])(
    'limits automatic reports to one timeout after a slow %s read',
    async (surface) => {
      vi.useFakeTimers();
      const requests = vi.fn((url: string, init?: RequestInit) =>
        url.includes('/fdsnws/') ? delayedResponse(6500, event, init) : hang(url, init),
      );
      vi.stubGlobal('fetch', requests);
      const pending =
        surface === 'resource'
          ? resourceLookup()
          : runToolContract(earthquakeGetEvent, { event_id }).then((r) => r.structuredContent);
      await vi.runAllTimersAsync();
      expect(await pending).toMatchObject({
        event: { id: event_id },
        feltReportsUnavailable: true,
      });
      expect(requests).toHaveBeenCalledTimes(2);
    },
  );
  it('allows an explicit tensor retry after the automatic report budget expires', async () => {
    vi.useFakeTimers();
    let tensors = 0;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url.includes('/fdsnws/')) return event();
      if (url.includes('/mtws/') && ++tensors === 2)
        return Response.json([{ ev_unid: event_id, mt_id: 1, mt_preferred: true, mt_mw: 7.1 }]);
      return hang(url, init);
    });
    const pending = runToolContract(earthquakeGetEvent, { event_id, include: ['moment_tensors'] });
    await vi.runAllTimersAsync();
    expect((await pending).structuredContent).toMatchObject({
      event: { id: event_id },
      feltReportsUnavailable: true,
      moment_tensors: [{ magnitude: 7.1 }],
    });
  });
  it('retries transient failures independently without repeating the event lookup', async () => {
    vi.useFakeTimers();
    let attempts = 0;
    const urls = stub((url) => {
      if (url.pathname.endsWith('/query')) return event();
      if (url.pathname.includes('mtws')) return new Response(null, { status: 204 });
      attempts++;
      if (attempts === 1) return new Response(null, { status: 503 });
      if (attempts === 2) return new Response('<html>busy</html>');
      return reports(report(event_id, 1));
    });
    const pending = runToolContract(earthquakeGetEvent, { event_id, include: ['moment_tensors'] });
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(attempts).toBe(3);
    expect(urls).toHaveLength(5);
    expect(result.structuredContent).toMatchObject({
      event: { emsc_felt_reports: 1 },
      unavailable_includes: [{ group: 'moment_tensors', reason: 'fetch_failed' }],
    });
    expect(result.structuredContent).not.toHaveProperty('feltReportsUnavailable');
  });
  it('keeps a report count after a tensor lookup fails without asserting publication', async () => {
    const urls = stub((url) =>
      url.pathname.endsWith('/query')
        ? event()
        : url.pathname.includes('mtws')
          ? Response.json([{ ev_unid: '19980101_0000021', mt_preferred: true }])
          : reports(report(event_id, 8)),
    );
    const result = await runToolContract(earthquakeGetEvent, {
      event_id,
      include: ['moment_tensors'],
    });
    expect(urls).toHaveLength(3);
    expect(result.structuredContent).toMatchObject({
      event: { emsc_felt_reports: 8 },
      unavailable_includes: [{ group: 'moment_tensors', reason: 'fetch_failed' }],
    });
    const text = JSON.stringify(result.content);
    expect(text).toContain('EMSC-CSEM felt reports: 8');
    expect(text).toContain('moment_tensors: fetch_failed');
    expect(text).not.toContain('product exists');
  });
});

describe('EMSC search', () => {
  const unid = (index: number) => `20261224_${String(index).padStart(7, '0')}`;
  const page = (size: number) =>
    Response.json({
      type: 'FeatureCollection',
      features: Array.from({ length: size }, (_, i) => ({
        type: 'Feature',
        properties: {
          unid: unid(i),
          time: '2026-12-24T12:00:00Z',
          lastupdate: '2026-12-24T12:10:00Z',
          lat: 1,
          lon: 2,
          depth: 3,
        },
      })),
    });
  it('counts retries and backoff against one report budget across all search batches', async () => {
    vi.useFakeTimers();
    const started = Date.now();
    let attempts = 0;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url.includes('/query')) return page(999);
      if (++attempts <= 3) return new Response(null, { status: 429 });
      return hang(url, init);
    });
    const pending = runToolContract(earthquakeSearchEvents, { source: 'emsc', limit: 1000 });
    await vi.runAllTimersAsync();
    const r = await pending;
    expect(r.structuredContent).toMatchObject({
      count: 999,
      totalCount: 999,
      feltReportsUnavailable: true,
    });
    expect(JSON.stringify(r.content)).toContain('EMSC-CSEM felt reports unavailable');
    expect(Date.now() - started).toBeLessThanOrEqual(10_000);
    expect(attempts).toBe(6);
  });
  it('preserves event order, listed zeros, and an unlisted row on a short page', async () => {
    const urls = stub((url) =>
      url.pathname.endsWith('/query') ? page(3) : reports(report(unid(2), 0), report(unid(0), 17)),
    );
    const result = await runToolContract(earthquakeSearchEvents, {
      source: 'emsc',
      min_felt: 30,
      offset: 4,
    });
    expect(urls).toHaveLength(2);
    expect(urls[1]?.searchParams.get('unids')).toBe(
      '[20261224_0000000,20261224_0000001,20261224_0000002]',
    );
    expect(result.structuredContent).toMatchObject({
      totalCount: 6,
      ignoredFilters: ['min_felt'],
      events: [
        { id: unid(0), emsc_felt_reports: 17 },
        { id: unid(1) },
        { id: unid(2), emsc_felt_reports: 0 },
      ],
    });
    expect(result.structuredContent).not.toHaveProperty('events.1.emsc_felt_reports');
    expect(result.structuredContent).not.toHaveProperty('feltReportsUnavailable');
    const text = JSON.stringify(result.content);
    expect(text).toContain('EMSC-CSEM felt reports: 0');
    expect(text).toContain('EMSC-CSEM felt reports: 17');
    expect(text).toContain('min_felt');
  });
  it('joins just the clamped page and keeps successful batches and paging after a malformed middle batch', async () => {
    const sizes: number[] = [];
    stub((url) => {
      if (url.pathname.endsWith('/query')) return page(1000);
      if (url.pathname.endsWith('/count')) return Response.json({ count: 1500 });
      const ids = url.searchParams.get('unids')?.slice(1, -1).split(',') ?? [];
      sizes.push(ids.length);
      if (ids[0] === unid(400)) return new Response('');
      return reports(report(ids[0] ?? '', 11));
    });
    const result = await runToolContract(earthquakeSearchEvents, { source: 'emsc', limit: 1001 });
    expect(sizes).toEqual([400, 400, 200]);
    expect(result.structuredContent).toMatchObject({
      count: 1000,
      totalCount: 1500,
      nextOffset: 1001,
      truncated: true,
      feltReportsUnavailable: true,
    });
    expect(result.structuredContent).toHaveProperty('events.0.emsc_felt_reports', 11);
    expect(result.structuredContent).not.toHaveProperty('events.400.emsc_felt_reports');
    expect(result.structuredContent).toHaveProperty('events.800.emsc_felt_reports', 11);
    const text = JSON.stringify(result.content);
    expect(text).toContain('EMSC-CSEM felt reports unavailable');
    expect(text).toContain('applied limit 1000');
    expect(text).toContain('offset=1001');
  });
  it('sends only the returned valid IDs when an upstream overdelivers or supplies a blank ID', async () => {
    const urls = stub((url) =>
      url.pathname.endsWith('/query')
        ? Response.json({
            type: 'FeatureCollection',
            features: ['', unid(1), unid(2)].map((id) => ({
              type: 'Feature',
              properties: {
                unid: id,
                lat: 1,
                lon: 2,
                depth: 3,
                time: '2026-12-24T12:00:00Z',
                lastupdate: '2026-12-24T12:10:00Z',
              },
            })),
          })
        : reports(report(unid(1), 2)),
    );
    const result = await runToolContract(earthquakeSearchEvents, { source: 'emsc', limit: 2 });
    expect(urls).toHaveLength(2);
    expect(urls[1]?.searchParams.get('unids')).toBe('[20261224_0000001]');
    expect(result.structuredContent).toMatchObject({
      count: 2,
      feltReportsUnavailable: true,
      events: [{ id: '' }, { id: unid(1), emsc_felt_reports: 2 }],
    });
  });
  it('does not send an empty unids list past the last page', async () => {
    const urls = stub(noReports);
    const result = await runToolContract(earthquakeSearchEvents, { source: 'emsc', offset: 1001 });
    expect(urls).toHaveLength(1);
    expect(result.structuredContent).toMatchObject({ events: [], count: 0 });
    expect(result.structuredContent).not.toHaveProperty('feltReportsUnavailable');
  });
});

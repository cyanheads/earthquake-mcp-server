/**
 * @fileoverview Exercise PAGER and ShakeAlert together through the service and both MCP outputs.
 * @module tests/tools/earthquake-event-products-wire.test
 */

import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { marked } from 'marked';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { earthquakeGetEvent } from '@/mcp-server/tools/definitions/earthquake-get-event.tool.js';
import { initUsgsService } from '@/services/usgs/usgs-service.js';
import { fixture, hang, pagerFiles, stubUsgsEvent } from '../helpers/usgs-fetch-stub.js';

beforeEach(() => {
  initUsgsService({} as AppConfig, {} as StorageService, 'https://earthquake.usgs.gov', 5000);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const event_id = 'us6000u18k';
const cityUrl =
  'https://earthquake.usgs.gov/product/losspager/us6000u18k/us/1793723988986/json/cities.json';
const alertUrl =
  'https://earthquake.usgs.gov/product/shake-alert/ew1776130160/ew/1776130485682/summary.json';

/** Combine two product captures so the same call exercises independent downloads. */
function detail(
  status = 'CONFIRMED',
  summary: string | null = alertUrl,
  cities: string | null = cityUrl,
) {
  const raw = JSON.parse(fixture('us6000u18k.detail.json'));
  const products = raw.properties.products;
  if (cities) products.losspager[0].contents['json/cities.json'] = { url: cities };
  products['shake-alert'] = [
    {
      status,
      updateTime: 1776130485682,
      properties: { 'review-status': 'reviewed' },
      contents: summary ? { 'summary.json': { url: summary } } : {},
    },
  ];
  return () => Response.json(raw);
}

function markdown(result: Awaited<ReturnType<typeof runToolContract>>) {
  return result.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n');
}

it('renders the first message, every selected city and regional PAGER context on one call', async () => {
  const { urls } = stubUsgsEvent(
    event_id,
    {
      losspager: { ...pagerFiles(event_id), 'json/cities.json': 'us6000u18k.pager.cities.json' },
      'shake-alert': 'nn00914068.shake-alert.json',
    },
    detail(),
  );
  const result = await runToolContract(earthquakeGetEvent, {
    event_id,
    include: ['shake_alert', 'city_shaking', 'pager', 'city_shaking', 'shake_alert'],
  });
  expect(urls).toHaveLength(6);
  expect(urls.filter((url) => url === cityUrl)).toHaveLength(1);
  expect(urls.filter((url) => url === alertUrl)).toHaveLength(1);
  expect(result.structuredContent).toMatchObject({
    shake_alert: {
      announcement: 'Reviewed: ShakeAlert Message issued at 2026-04-14 01:29:28.8 UTC.',
      phone_alerts: 'WEA delivery not confirmed.',
      status: 'CONFIRMED',
      review_status: 'reviewed',
      version_updated: '2026-04-14T01:34:45.682Z',
      initial_alert: { seconds_after_origin: 17.33, magnitude: 5.3, num_stations: 4 },
      cities: [
        { name: 'Carson City' },
        { name: 'Reno' },
        { name: 'South Lake Tahoe' },
        {
          name: 'Sacramento',
          distance_km: 229.97479436590007,
          warning_time_s: 47.51284699241063,
          mmi: 2,
        },
      ],
    },
    city_shaking: {
      version_updated: '2026-11-03T16:39:48.986Z',
      city_count: 4,
      cities: [
        { name: 'Tonosi' },
        { name: 'Chitre', mmi: 6.4572563171 },
        { name: 'Desamparados', latitude: 10.0315 },
        { name: 'Desamparados', latitude: 9.8967 },
      ],
    },
    pager: { context: { past_earthquake: expect.stringContaining('Valle de la Estrella') } },
  });
  const text = markdown(result);
  expect(text).toContain('PAGER modeled shaking by city (4, highest MMI first)');
  expect(text).toContain('PAGER updated: 2026-11-03T16:39:48.986Z');
  expect(text).toContain('| Chitre |  | 6.4572563171 | 7.9667 | -80.4333 | 46191 | false |');
  expect(text.match(/\| Desamparados \|/g)).toHaveLength(2);
  expect(text).toContain(
    'Status: CONFIRMED | Review status: reviewed | Updated: 2026-04-14T01:34:45.682Z',
  );
  expect(text).toContain('Initial alert: 17.33 s after origin | Magnitude: 5.3 | Stations: 4');
  expect(text).toContain('WEA delivery not confirmed.');
  expect(text).toContain('| Sacramento | 229.97479436590007 | 47.51284699241063 | 2 |');
  expect(text).toContain('Building vulnerability: Overall, the population');
  expect(text).toContain('Past earthquake: A magnitude 7.6 earthquake');
  expect(text).toContain('Secondary hazards: Recent earthquakes');
});

it('keeps PAGER cities on the preferred product even when reading earlier estimates or history', async () => {
  const id = 'us6000tjl2';
  const history = 'us6000tjl2.superseded.json';
  const raw = JSON.parse(fixture(history));
  const preferred = raw.properties.products.losspager[0];
  raw.properties.products.losspager = [preferred];
  const url =
    'https://earthquake.usgs.gov/product/losspager/us6000tjl2/us/1788821915886/json/cities.json';
  preferred.contents['json/cities.json'] = { url };
  const { urls } = stubUsgsEvent(
    id,
    {
      losspager: {
        'json/alerts.json': 'us6000tjl2.v7-first.alerts.json',
        'json/exposures.json': 'us6000tjl2.v7-first.exposures.json',
        'json/comments.json': (req) =>
          Response.json({
            historical_comment: req.pathname.includes('/1786368203447/') ? '76 km' : '77 km',
          }),
        'json/cities.json': () => Response.json({ all_cities: [] }),
      },
    },
    () => Response.json(raw),
    history,
  );
  for (const pager_version of ['first', 'latest', 'all'] as const) {
    const offset = urls.length;
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: id,
      include: ['city_shaking', 'pager'],
      pager_version,
    });
    expect(result.structuredContent).toHaveProperty('city_shaking', {
      version_updated: '2026-09-07T22:58:35.886Z',
      city_count: 0,
      cities: [],
    });
    expect(markdown(result)).toContain('_PAGER lists no cities._');
    expect(urls.slice(offset)).toContain(url);
    if (pager_version === 'all') {
      expect(urls.slice(offset)).toHaveLength(3);
      expect(result.structuredContent).not.toHaveProperty('pager');
      expect(markdown(result)).not.toContain('Past earthquake:');
    } else {
      const distance = pager_version === 'first' ? '76 km' : '77 km';
      expect(result.structuredContent).toMatchObject({
        pager: { context: { past_earthquake: distance } },
      });
      expect(markdown(result)).toContain(`Past earthquake: ${distance}`);
    }
  }
});

it('does not fetch unrequested files or accept city_shaking as a pager_version gate', async () => {
  const { urls } = stubUsgsEvent(event_id, {}, detail());
  const invalid = await runToolContract(earthquakeGetEvent, {
    event_id,
    include: ['city_shaking'],
    pager_version: 'first',
  });
  expect(invalid.structuredContent).toMatchObject({
    error: { data: { reason: 'invalid_pager_version' } },
  });
  expect(markdown(invalid)).toContain('Recovery:');
  expect(urls).toHaveLength(0);
  const plain = await runToolContract(earthquakeGetEvent, { event_id });
  expect(urls).toHaveLength(1);
  expect(plain.structuredContent).not.toHaveProperty('city_shaking');
  expect(plain.structuredContent).not.toHaveProperty('shake_alert');
});

it('distinguishes a missed message from an unpublished summary without fetching either', async () => {
  const missed = stubUsgsEvent(event_id, {}, detail('MISSED', null));
  const result = await runToolContract(earthquakeGetEvent, { event_id, include: ['shake_alert'] });
  expect(missed.urls).toHaveLength(1);
  expect(result.structuredContent).toHaveProperty('shake_alert', {
    status: 'MISSED',
    review_status: 'reviewed',
    version_updated: '2026-04-14T01:34:45.682Z',
  });
  expect(markdown(result)).toContain('Status: MISSED');
  expect(markdown(result)).not.toContain('Initial alert:');
  const absent = stubUsgsEvent(event_id, {}, detail('CONFIRMED', null, null));
  const noFiles = await runToolContract(earthquakeGetEvent, {
    event_id,
    include: ['shake_alert', 'city_shaking'],
  });
  expect(absent.urls).toHaveLength(1);
  expect(noFiles.structuredContent).toHaveProperty('unavailable_includes', [
    { group: 'city_shaking', reason: 'not_published' },
    { group: 'shake_alert', reason: 'not_published' },
  ]);
  expect(markdown(noFiles)).toContain('shake_alert: not_published');
  expect(markdown(noFiles)).toContain('city_shaking: not_published');
});

it('isolates parse errors, enforcing product URL restrictions before download', async () => {
  const { urls } = stubUsgsEvent(
    event_id,
    {
      losspager: {
        ...pagerFiles(event_id),
        'json/cities.json': () => Response.json({ all_cities: [{}] }),
      },
    },
    detail('CONFIRMED', 'https://example.org/summary.json'),
  );
  const failed = await runToolContract(earthquakeGetEvent, {
    event_id,
    include: ['pager', 'city_shaking', 'shake_alert'],
  });
  expect(urls).toHaveLength(5);
  expect(urls.every((url) => url.startsWith('https://earthquake.usgs.gov/'))).toBe(true);
  expect(failed.structuredContent).toHaveProperty('unavailable_includes', [
    { group: 'city_shaking', reason: 'fetch_failed' },
    { group: 'shake_alert', reason: 'fetch_failed' },
  ]);
  expect(failed.structuredContent).toHaveProperty('pager.context');
  expect(markdown(failed)).toContain('city_shaking: fetch_failed');
  expect(markdown(failed)).toContain('shake_alert: fetch_failed');
});

it('keeps a zero MMI tie, unknown populations and multiline text recoverable', async () => {
  const unsafe = '[x](https://example.org)\n# Header';
  const city = { name: unsafe, lat: 0, lon: 0, pop: 0, iscap: false, ccode: 'BD', mmi: 0 };
  stubUsgsEvent(
    event_id,
    {
      losspager: {
        ...pagerFiles(event_id),
        'json/cities.json': () =>
          Response.json({ all_cities: [city, { ...city, name: 'Next', pop: 8, iscap: true }] }),
        'json/comments.json': () => Response.json({ struct_comment: unsafe }),
      },
      'shake-alert': () =>
        Response.json({
          properties: { announcement: unsafe },
          cities: {
            features: [{ properties: { name: unsafe, citydist: 0, warning_time: 0, mmi: '1' } }],
          },
        }),
    },
    detail(),
  );
  const result = await runToolContract(earthquakeGetEvent, {
    event_id,
    include: ['city_shaking', 'shake_alert', 'pager'],
  });
  expect(result.structuredContent).toMatchObject({
    city_shaking: {
      cities: [
        { name: unsafe, country_code: 'BD' },
        { name: 'Next', is_capital: true, population: 8 },
      ],
    },
  });
  expect(result.structuredContent).not.toHaveProperty('city_shaking.cities.0.population');
  expect(result.structuredContent).toHaveProperty('pager.context.building_vulnerability', unsafe);
  expect(result.structuredContent).toHaveProperty('shake_alert.announcement', unsafe);
  expect(result.structuredContent).toHaveProperty('shake_alert.cities.0.warning_time_s', 0);
  const text = markdown(result);
  expect(text).toContain('"country_code": "BD"');
  expect(text).toContain('"warning_time_s": 0');
  expect(text).toContain('"mmi": 1');
  expect(text).toContain(JSON.stringify(unsafe));
  const html = marked.parse(text, { async: false });
  expect(html).not.toContain('href="https://example.org"');
  expect(html).not.toContain('<h1>Header');
});

it.each(['city_shaking', 'shake_alert'] as const)(
  'propagates cancellation during %s with no retry',
  async (group) => {
    const controller = new AbortController();
    const cancel = (url: URL, init?: RequestInit) => {
      controller.abort();
      return hang(url, init);
    };
    const { urls } = stubUsgsEvent(
      event_id,
      { losspager: cancel, 'shake-alert': cancel },
      detail(),
    );
    const result = await runToolContract(
      earthquakeGetEvent,
      { event_id, include: [group] },
      { context: { signal: controller.signal } },
    );
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
    expect(markdown(result)).toContain('was aborted');
    expect(urls).toHaveLength(2);
  },
);

/**
 * @fileoverview Wire-level tests for earthquake_get_event over the real service path:
 * a fetch stub serves single-event captures trimmed from live USGS responses, and
 * `runToolContract` assembles the reply both client surfaces receive.
 * @module tests/tools/earthquake-get-event-wire.test
 */

import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { marked, type Tokens } from 'marked';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { earthquakeEventResource } from '@/mcp-server/resources/definitions/earthquake-event.resource.js';
import { earthquakeGetEvent } from '@/mcp-server/tools/definitions/earthquake-get-event.tool.js';
import { earthquakeGetFeed } from '@/mcp-server/tools/definitions/earthquake-get-feed.tool.js';
import { earthquakeSearchEvents } from '@/mcp-server/tools/definitions/earthquake-search-events.tool.js';
import { initEmscService } from '@/services/emsc/emsc-service.js';
import { initUsgsService } from '@/services/usgs/usgs-service.js';
import {
  emscFixture,
  fixture,
  hang,
  oafRevision,
  pagerFiles,
  stubUsgsEvent,
} from '../helpers/usgs-fetch-stub.js';

/** Serves only the event's detail capture; a product request would be unexpected. */
const stubDetail = (eventId: string) => stubUsgsEvent(eventId).fetchMock;

const markdown = (result: { content?: unknown }) =>
  (result.content as { text: string }[]).map((block) => block.text).join('\n');

beforeEach(() => {
  initUsgsService({} as AppConfig, {} as StorageService, 'https://earthquake.usgs.gov', 5000);
  initEmscService({} as AppConfig, {} as StorageService, 'https://www.seismicportal.eu', 5000);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Stub `fetch` with one responder, recording every requested URL. */
function stubFetch(responder: (url: URL, init?: RequestInit) => Response | Promise<Response>) {
  const urls: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      urls.push(url);
      return await responder(url, init);
    }),
  );
  return urls;
}

/** SeismicPortal answering the Ridgecrest unid by ID and the search that finds it. */
function seismicPortal(url: URL): Response {
  if (url.hostname !== 'www.seismicportal.eu') throw new Error(`unexpected fetch ${url.href}`);
  if (url.pathname === '/testimonies-ws/api/search') return new Response(null, { status: 204 });
  if (url.pathname === '/mtws/api/search') return Response.json({});
  return new Response(
    emscFixture(
      url.searchParams.get('eventid') === '20190706_0000043'
        ? '20190706_0000043.json'
        : '20190706_0000043.search.json',
    ),
  );
}

const recovery = (reason: string) =>
  earthquakeGetEvent.errors?.find((entry) => entry.reason === reason)?.recovery;

describe('aftershock forecast version selection', () => {
  const eventId = 'us6000u18k';

  it('requires aftershock_forecast when forecast_version is set', async () => {
    const { urls } = stubUsgsEvent('us6000u18k');
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: 'us6000u18k',
      forecast_version: 'all',
    });
    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          data: {
            reason: 'invalid_forecast_version',
            retryable: false,
            recovery: { hint: recovery('invalid_forecast_version') },
          },
        },
      },
    });
    expect(JSON.stringify(result.content)).toContain('aftershock_forecast');
    expect(urls).toEqual([]);
  });

  it('returns chronological rows, preserves successes and failures, and shares the PAGER history request', async () => {
    const history = JSON.parse(fixture(`${eventId}.detail.json`));
    history.properties.products.oaf = [
      oafRevision(6000),
      oafRevision(2000),
      { updateTime: 3000 },
      oafRevision(1000, { updateTime: 1000, status: 'DELETE' }),
      oafRevision(4000),
      { contents: {} },
      oafRevision(5000),
    ];
    const forecast = JSON.parse(fixture(`${eventId}.forecast.json`));
    forecast.observations = [
      { magnitude: 3, count: 15 },
      { magnitude: 5, count: 0 },
    ];
    forecast.model.name = 'Forecast *model*';
    const { urls } = stubUsgsEvent(
      eventId,
      {
        oaf: (url) => {
          if (url.pathname.includes('/4000/')) return new Response('malformed');
          if (url.pathname.includes('/5000/')) return new Response('missing', { status: 404 });
          const model = structuredClone(forecast.model);
          if (url.pathname.includes('/2000/')) model.parameters.regionCenterLat = 7.5;
          return Response.json({ ...forecast, model, creationTime: 1000 });
        },
      },
      undefined,
      () => Response.json(history),
    );
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: eventId,
      include: ['aftershock_forecast', 'pager'],
      forecast_version: 'all',
      pager_version: 'all',
    });
    const structured = result.structuredContent;
    const success = {
      created: '1970-01-01T00:00:01.000Z',
      observed: [
        { magnitude: 3, count: 15 },
        { magnitude: 5, count: 0 },
      ],
      model: 'Forecast *model*',
      windows: expect.arrayContaining([
        {
          label: '1 Week',
          start: expect.any(String),
          end: expect.any(String),
          above_mainshock: expect.any(Object),
          bins: expect.arrayContaining([
            expect.objectContaining({ magnitude: 5, probability: 0.3919 }),
          ]),
        },
      ]),
    };
    expect(structured).toMatchObject({
      aftershock_forecasts: [
        {
          version_updated: '1970-01-01T00:00:02.000Z',
          ...success,
          region: { latitude: 7.5, longitude: -80.7496, radius_km: 381.6 },
        },
        { version_updated: '1970-01-01T00:00:03.000Z', reason: 'fetch_failed' },
        { version_updated: '1970-01-01T00:00:04.000Z', reason: 'fetch_failed' },
        { version_updated: '1970-01-01T00:00:05.000Z', reason: 'fetch_failed' },
        {
          version_updated: '1970-01-01T00:00:06.000Z',
          ...success,
          region: { latitude: 7.5532, longitude: -80.7496, radius_km: 381.6 },
        },
        { reason: 'fetch_failed' },
      ],
      pager_versions: [{ version_updated: '2026-11-03T16:39:48.986Z' }],
    });
    expect(structured).not.toHaveProperty('aftershock_forecast');
    expect(structured).not.toHaveProperty('unavailable_includes');
    const rows = (structured as { aftershock_forecasts: object[] }).aftershock_forecasts;
    for (const index of [1, 2, 3, 5]) {
      expect(rows[index]).not.toHaveProperty('created');
      expect(rows[index]).not.toHaveProperty('region');
    }
    const text = (result.content as { text: string }[])[0]?.text ?? '';
    expect(text.match(/^Region: .+$/gm)).toEqual([
      'Region: 7.5°, -80.7496° | Radius: 381.6 km',
      'Region: 7.5532°, -80.7496° | Radius: 381.6 km',
    ]);
    expect(text.match(/Reason: fetch_failed/g)).toHaveLength(4);
    expect(text).toContain('**Version updated:** unknown');
    expect(text).toContain('1970-01-01T00:00:03.000Z');
    expect(text).toContain('| 5 | 0 |');
    expect(text).toContain('| 5 | 0.3919 | 0 | 0 | 3 |');
    expect(text).toContain('Model: Forecast \\*model\\*');
    expect(urls.filter((url) => url.includes('includesuperseded=true'))).toHaveLength(1);
    expect(
      urls
        .filter((url) => url.includes('/product/oaf/'))
        .map((url) => new URL(url).pathname.split('/')[5])
        .sort(),
    ).toEqual(['2000', '4000', '5000', '6000']);
  });

  it.each(['first', 'latest'] as const)('returns one forecast for %s', async (forecast_version) => {
    const history = JSON.parse(fixture(`${eventId}.detail.json`));
    history.properties.products.oaf = [
      oafRevision(6000),
      oafRevision(2000),
      oafRevision(1000, { updateTime: 1000, status: 'DELETE' }),
    ];
    const { urls } = stubUsgsEvent(eventId, { oaf: `${eventId}.forecast.json` }, undefined, () =>
      Response.json(history),
    );
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: eventId,
      include: ['aftershock_forecast'],
      forecast_version,
    });
    expect(result.structuredContent).toMatchObject({
      aftershock_forecast: {
        created: '2026-10-26T15:54:39.480Z',
        region: { latitude: 7.5532, longitude: -80.7496, radius_km: 381.6 },
      },
    });
    expect(result.structuredContent).not.toHaveProperty('aftershock_forecasts');
    expect(JSON.stringify(result.content)).toContain('### Aftershock forecast (USGS OAF)');
    expect(JSON.stringify(result.content)).toContain(
      'Region: 7.5532°, -80.7496° | Radius: 381.6 km',
    );
    expect(urls.filter((url) => url.includes('includesuperseded=true'))).toHaveLength(
      forecast_version === 'first' ? 1 : 0,
    );
    expect(urls.filter((url) => url.includes('/product/oaf/'))).toEqual([
      `https://earthquake.usgs.gov/product/oaf/${eventId}/us/${forecast_version === 'first' ? 2000 : 1793030666272}/forecast.json`,
    ]);
  });

  it('keeps a forecast with an unrepresentable radius and omits only its region', async () => {
    const raw = fixture(`${eventId}.forecast.json`).replace(
      /"regionRadius":\s*381\.6/,
      '"regionRadius":1e999',
    );
    expect(JSON.parse(raw).model.parameters.regionRadius).toBe(Infinity);
    const { urls } = stubUsgsEvent(eventId, { oaf: () => new Response(raw) });
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: eventId,
      include: ['aftershock_forecast'],
    });
    expect(urls).toHaveLength(2);
    expect(result.structuredContent).toHaveProperty(
      'aftershock_forecast.advisory_window',
      '1 Month',
    );
    expect(result.structuredContent).not.toHaveProperty('aftershock_forecast.region');
    expect(result.structuredContent).not.toHaveProperty('unavailable_includes');
    expect(JSON.stringify(result.content)).not.toContain('Region:');
  });

  it.each([
    [
      'deleted history',
      [oafRevision(1000, { updateTime: 1000, status: 'DELETE' })],
      'all',
      'not_published',
    ],
    ['missing first file', [{ updateTime: 1000 }, oafRevision(2000)], 'first', 'not_published'],
    ['unknown earliest', [oafRevision(2000), oafRevision(1000, {})], 'first', 'fetch_failed'],
    ['failed history request', null, 'all', 'fetch_failed'],
  ] as const)(
    'reports %s without inventing a forecast or requesting files',
    async (_name, revisions, forecast_version, reason) => {
      const history = JSON.parse(fixture(`${eventId}.detail.json`));
      history.properties.products.oaf = revisions;
      const { urls } = stubUsgsEvent(eventId, {}, undefined, () =>
        revisions === null ? new Response(null, { status: 404 }) : Response.json(history),
      );
      const result = await runToolContract(earthquakeGetEvent, {
        event_id: eventId,
        include: ['aftershock_forecast'],
        forecast_version,
      });
      expect(result.structuredContent).toMatchObject({
        unavailable_includes: [{ group: 'aftershock_forecast', reason }],
      });
      expect(result.structuredContent).not.toHaveProperty('aftershock_forecast');
      expect(result.structuredContent).not.toHaveProperty('aftershock_forecasts');
      expect(JSON.stringify(result.content)).toContain(`aftershock_forecast: ${reason}`);
      expect(urls).toHaveLength(2);
    },
  );

  it('uses only ordinary detail for events with no published forecast', async () => {
    const { urls } = stubUsgsEvent('us6000m0yg');
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: 'us6000m0yg',
      include: ['aftershock_forecast'],
      forecast_version: 'all',
    });
    expect(result.structuredContent).toMatchObject({
      unavailable_includes: [{ group: 'aftershock_forecast', reason: 'not_published' }],
    });
    expect(result.structuredContent).not.toHaveProperty('aftershock_forecasts');
    expect(JSON.stringify(result.content)).toContain('aftershock_forecast: not_published');
    expect(urls).toHaveLength(1);
  });
});

describe('literal event text on the wire', () => {
  const eventId = 'us6000u18k';
  const title = 'M 5.1 - Ridge ###';
  const place = '5 km N of *Ridge* [A](https://example.test)';
  const url = 'https://example.test/a_(b)?q=%2A&x=2';
  const detailUrl = 'https://example.test/detail_(b)?q=%2A&x=2';

  function eventResponse(changes: object) {
    const event = JSON.parse(fixture(`${eventId}.detail.json`));
    Object.assign(event.properties, { title, place, url, ...changes });
    return event;
  }

  it.each(['get', 'search', 'feed'])('preserves literal text and the link in %s', async (mode) => {
    const event = eventResponse({});
    const body = {
      type: 'FeatureCollection',
      features: [event],
      metadata: { count: 1, generated: 1791549366036 },
    };
    stubFetch((request) => Response.json(request.searchParams.has('eventid') ? event : body));
    const result =
      mode === 'get'
        ? await runToolContract(earthquakeGetEvent, { event_id: eventId })
        : mode === 'search'
          ? await runToolContract(earthquakeSearchEvents, {})
          : await runToolContract(earthquakeGetFeed, {});
    expect(result.structuredContent).toMatchObject(
      mode === 'get'
        ? { event: { title, place, event_url: url } }
        : { events: [{ title, place, event_url: url }] },
    );
    const html = marked.parse(markdown(result), { async: false, gfm: false });
    expect(html).toContain('DYFI reports: 2005');
    expect(html).not.toContain('Felt by');
    expect(html).toContain(`<h2>${title}</h2>`);
    expect(html).toContain(place);
    expect(html).toContain('href="https://example.test/a_(b)?q=%2A&amp;x=2"');
  });

  it('preserves multiline titles and table fields in parsed JSON blocks', async () => {
    const multilineTitle = `${title}\r\n\nAnother line`;
    const color = '*red* | \\code\n\nsecond line';
    const impact = '# Severe\n1. Further details\n\nFinal line';
    const event = eventResponse({ title: multilineTitle, detail: detailUrl });
    const alerts = JSON.parse(fixture(`${eventId}.pager.alerts.json`));
    alerts.fatality.bins[0].color = color;
    stubUsgsEvent(
      eventId,
      {
        losspager: {
          ...pagerFiles(eventId),
          'json/alerts.json': () => Response.json(alerts),
          'json/comments.json': () => Response.json({ impact1: impact }),
        },
      },
      () => Response.json(event),
    );
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: eventId,
      include: ['pager'],
    });
    const structured = result.structuredContent as { pager: object };
    expect(structured).toMatchObject({
      event: { title: multilineTitle, event_url: url, detail_url: detailUrl },
      pager: { impact: [impact] },
    });
    expect(structured.pager).toHaveProperty('fatality.bins.0.color', color);
    const blocks = marked
      .lexer(markdown(result))
      .filter((token): token is Tokens.Code => token.type === 'code');
    expect(blocks.map(({ lang }) => lang)).toEqual(['json', 'json']);
    expect(blocks.map(({ text }) => JSON.parse(text))).toEqual([
      { title: multilineTitle },
      structured.pager,
    ]);
    const html = marked.parse(markdown(result), { async: false });
    expect(html).toContain('href="https://example.test/a_(b)?q=%2A&amp;x=2"');
    expect(html).toContain('href="https://example.test/detail_(b)?q=%2A&amp;x=2"');
  });

  it.each(['#######', '  A ridge ###  '])(
    'round-trips a heading containing %j',
    async (edgeTitle) => {
      stubUsgsEvent(eventId, {}, () => Response.json(eventResponse({ title: edgeTitle })));
      const result = await runToolContract(earthquakeGetEvent, { event_id: eventId });
      expect(result.structuredContent).toMatchObject({ event: { title: edgeTitle } });
      const html = marked.parse(markdown(result), { async: false, gfm: false });
      expect(html).toContain(`<h2>${edgeTitle}</h2>`);
    },
  );

  it('preserves every line break in ordinary PAGER impact prose', async () => {
    const impact = '# Severe\n1. Further details\n\nFinal line';
    stubUsgsEvent(eventId, {
      losspager: {
        ...pagerFiles(eventId),
        'json/comments.json': () => Response.json({ impact1: impact }),
      },
    });
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: eventId,
      include: ['pager'],
    });
    expect(result.structuredContent).toMatchObject({ pager: { impact: [impact] } });
    const html = marked.parse(markdown(result), { async: false });
    expect(html.replaceAll('<br>', '\n')).toContain(`<li>${impact}</li>`);
  });

  it('keeps the PAGER total and every populated country in the exposure table', async () => {
    stubUsgsEvent(eventId, { losspager: pagerFiles(eventId) });
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: eventId,
      include: ['pager'],
    });
    const table = marked
      .lexer(markdown(result))
      .findLast((token): token is Tokens.Table => token.type === 'table');
    expect(table?.rows.map((row) => row[0]?.text)).toEqual(['Total', 'CO', 'CR', 'NI', 'PA']);
  });

  it('renders the PAGER no-country note outside the exposure table', async () => {
    stubUsgsEvent(eventId, { losspager: pagerFiles('us6000u214') });
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: eventId,
      include: ['pager'],
    });
    expect(result.structuredContent).toMatchObject({ pager: { exposure: { countries: [] } } });
    const html = marked.parse(markdown(result), { async: false });
    expect(html).toMatch(/<\/table>\s*<p><em>PAGER lists no country rows\.<\/em><\/p>/);
  });
});

describe('earthquake_get_event — default response (characterization)', () => {
  it('returns event + detail for a product-poor event in one request', async () => {
    const fetchMock = stubDetail('us6000m0yg');
    const result = await runToolContract(earthquakeGetEvent, { event_id: 'us6000m0yg' });
    expect(result.isError).not.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Snapshots sort keys; the wire order is pinned separately.
    expect(Object.keys(result.structuredContent ?? {})).toEqual(['event', 'detail']);
    expect(result.structuredContent).toMatchInlineSnapshot(`
      {
        "detail": {
          "origin": {
            "azimuthal_gap_deg": 90,
            "depth_error_km": 1.835,
            "depth_type": "operator assigned",
            "horizontal_error_km": 5.23,
            "num_stations_used": 65,
            "review_status": "reviewed",
            "version_updated": "2024-03-09T21:38:23.040Z",
          },
        },
        "event": {
          "alert": null,
          "auth": "us",
          "azimuthal_gap_deg": 90,
          "cdi": null,
          "depth_km": 10,
          "event_type": "earthquake",
          "event_url": "https://earthquake.usgs.gov/earthquakes/eventpage/us6000m0yg",
          "felt": null,
          "id": "us6000m0yg",
          "latitude": 37.8107,
          "longitude": 137.5664,
          "magnitude": 5.1,
          "magnitude_type": "mb",
          "minimum_distance_deg": 0.592,
          "mmi": null,
          "num_stations_used": 65,
          "place": "73 km WSW of Sado, Japan",
          "product_types": [
            "origin",
            "phase-data",
          ],
          "significance": 400,
          "standard_error_s": 1.19,
          "status": "reviewed",
          "time": "2024-01-01T09:45:26.217Z",
          "title": "M 5.1 - 73 km WSW of Sado, Japan",
          "tsunami": 0,
          "updated": "2024-03-09T21:38:23.040Z",
        },
      }
    `);
    expect(result.content).toMatchInlineSnapshot(`
      [
        {
          "text": "## M 5.1 - 73 km WSW of Sado, Japan
      **ID:** us6000m0yg | **Magnitude:** 5.1 (mb) | **Depth:** 10 km
      **Place:** 73 km WSW of Sado, Japan
      **Event type:** earthquake
      **Time:** 2024-01-01T09:45:26.217Z | **Updated:** 2024-03-09T21:38:23.040Z
      **Location:** 37.8107°, 137.5664°
      **Location quality:** Azimuthal gap: 90° | Stations used: 65 | Nearest station: 0.592° | RMS residual: 1.19 s
      **USGS products:** origin, phase-data
      **Provenance:** Status: reviewed | Agency: us
      **PAGER Alert:** Not computed
      **Tsunami flag:** 0
      **Impact:** Significance: 400 | Not reported: DYFI felt reports, ShakeMap MMI on land, CDI
      **USGS page:** [https://earthquake.usgs.gov/earthquakes/eventpage/us6000m0yg](<https://earthquake.usgs.gov/earthquakes/eventpage/us6000m0yg>)

      ### Analysis products
      **Origin quality:** Azimuthal gap: 90° | Stations used: 65 | Horizontal error: 5.23 km | Depth error: 1.835 km | Depth type: operator assigned | Review status: reviewed | Updated: 2024-03-09T21:38:23.040Z",
          "type": "text",
        },
      ]
    `);
  });

  it('returns event + detail for a product-rich event in one request', async () => {
    const fetchMock = stubDetail('us6000u18k');
    const result = await runToolContract(earthquakeGetEvent, { event_id: 'us6000u18k' });
    expect(result.isError).not.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Snapshots sort keys; the wire order is pinned separately.
    expect(Object.keys(result.structuredContent ?? {})).toEqual(['event', 'detail']);
    expect(result.structuredContent).toMatchInlineSnapshot(`
      {
        "detail": {
          "dyfi": {
            "map_url": "https://earthquake.usgs.gov/product/dyfi/us6000u18k/us/1793155236371/us6000u18k_ciim.jpg",
            "max_cdi": 7.9,
            "responses": 2005,
            "version_updated": "2026-10-28T02:40:36.371Z",
          },
          "finite_fault": {
            "magnitude": 7.658392978073394,
            "magnitude_type": "Mw",
            "max_slip_m": 11.0582,
            "model_url": "https://earthquake.usgs.gov/product/finite-fault/us6000u18k_1/us/1792710177789/FFM.geojson",
            "plane_length_km": 55,
            "plane_width_km": 33.6,
            "review_status": "reviewed",
            "segments": [
              {
                "dip": 60,
                "length_km": 40.2535,
                "strike": 295,
                "width_km": 15.8694,
              },
              {
                "dip": 60,
                "length_km": 30.3908,
                "strike": 275,
                "width_km": 10.4684,
              },
              {
                "dip": 60,
                "length_km": 29.7304,
                "strike": 295,
                "width_km": 16.8376,
              },
            ],
            "top_depth_km": 0.3756443470178592,
            "version_updated": "2026-10-22T23:02:57.789Z",
          },
          "ground_failure": {
            "landslide": {
              "aggregate_hazard": 56,
              "hazard_1std": [
                52.88022258612495,
                59.83431358786954,
              ],
              "hazard_alert": "orange",
              "population": 200,
              "population_1std": [
                181.65789274669797,
                225.895023246377,
              ],
              "population_alert": "yellow",
            },
            "landslide_alert": "orange",
            "liquefaction": {
              "aggregate_hazard": 880,
              "hazard_1std": [
                837.404877472123,
                927.9112500600816,
              ],
              "hazard_alert": "orange",
              "population": 49000,
              "population_1std": [
                44984.44954486629,
                53138.377109414636,
              ],
              "population_alert": "orange",
            },
            "liquefaction_alert": "orange",
            "rupture_warning": true,
            "shakemap_version": 11,
            "version_updated": "2026-10-17T02:18:00.720Z",
          },
          "losspager": {
            "alert_level": "orange",
            "report_url": "https://earthquake.usgs.gov/product/losspager/us6000u18k/us/1793723988986/onepager.pdf",
            "review_status": "automatic",
            "version_updated": "2026-11-03T16:39:48.986Z",
          },
          "moment_tensor": {
            "derived_depth_km": 13.5,
            "magnitude": 7.7,
            "magnitude_type": "Mww",
            "nodal_plane_1": {
              "dip": 74.77,
              "rake": -155.3,
              "strike": 25.21,
            },
            "nodal_plane_2": {
              "dip": 66.22,
              "rake": -16.68,
              "strike": 288.32,
            },
            "nodal_planes_from": {
              "code": "us_6000u18k_mww",
              "product": "moment-tensor",
              "source": "us",
              "version_updated": "2026-10-09T18:27:59.040Z",
            },
            "percent_double_couple": 0.7789,
            "scalar_moment_nm": 377000000000000000000,
            "source": "us",
            "version_updated": "2026-10-09T18:27:59.040Z",
          },
          "origin": {
            "azimuthal_gap_deg": 45,
            "depth_error_km": 3.947,
            "depth_type": "from location",
            "horizontal_error_km": 6.48,
            "num_stations_used": 108,
            "review_status": "reviewed",
            "version_updated": "2026-10-09T18:27:59.040Z",
          },
          "sequence": {
            "end": "2027-10-27T02:21:23.226Z",
            "region": {
              "latitude": 7.5532,
              "longitude": -80.7496,
              "radius_km": 381.6,
            },
            "review_status": "reviewed",
            "start": "2026-09-09T17:56:06.036Z",
            "type": "sequence",
            "version_updated": "2026-10-26T16:04:26.275Z",
          },
          "shakemap": {
            "code_version": "4.5.0",
            "intensity_map_url": "https://earthquake.usgs.gov/product/shakemap/us6000u18k/us/1792203153463/download/intensity.jpg",
            "max_mmi": 7.936,
            "max_pga": 1.043,
            "max_pgv": 72.998,
            "process_time": "2026-10-17T02:10:47.000Z",
            "review_status": "automatic",
            "version": 11,
            "version_updated": "2026-10-17T02:12:33.463Z",
          },
        },
        "event": {
          "alert": "orange",
          "associated_ids": [
            "pt26282000",
            "usauto6000u18k",
          ],
          "auth": "us",
          "azimuthal_gap_deg": 45,
          "cdi": 7.9,
          "depth_km": 12.647,
          "event_type": "earthquake",
          "event_url": "https://earthquake.usgs.gov/earthquakes/eventpage/us6000u18k",
          "felt": 2005,
          "id": "us6000u18k",
          "latitude": 7.5868,
          "longitude": -80.769,
          "magnitude": 7.7,
          "magnitude_type": "mww",
          "minimum_distance_deg": 1.82,
          "mmi": 7.936,
          "num_stations_used": 108,
          "place": "12 km WSW of Pitaloza Arriba, Panama",
          "product_types": [
            "dyfi",
            "event-sequence",
            "finite-fault",
            "general-text",
            "ground-failure",
            "internal-moment-tensor",
            "losspager",
            "moment-tensor",
            "oaf",
            "origin",
            "phase-data",
            "shakemap",
          ],
          "significance": 1790,
          "standard_error_s": 0.84,
          "status": "reviewed",
          "time": "2026-10-09T17:56:06.036Z",
          "title": "M 7.7 - 12 km WSW of Pitaloza Arriba, Panama",
          "tsunami": 0,
          "updated": "2026-10-28T02:40:36.371Z",
        },
      }
    `);
    expect(result.content).toMatchInlineSnapshot(`
      [
        {
          "text": "## M 7.7 - 12 km WSW of Pitaloza Arriba, Panama
      **ID:** us6000u18k | **Magnitude:** 7.7 (mww) | **Depth:** 12.647 km
      **Associated IDs:** pt26282000, usauto6000u18k
      **Place:** 12 km WSW of Pitaloza Arriba, Panama
      **Event type:** earthquake
      **Time:** 2026-10-09T17:56:06.036Z | **Updated:** 2026-10-28T02:40:36.371Z
      **Location:** 7.5868°, -80.769°
      **Location quality:** Azimuthal gap: 45° | Stations used: 108 | Nearest station: 1.82° | RMS residual: 0.84 s
      **USGS products:** dyfi, event-sequence, finite-fault, general-text, ground-failure, internal-moment-tensor, losspager, moment-tensor, oaf, origin, phase-data, shakemap
      **Provenance:** Status: reviewed | Agency: us
      **PAGER Alert:** ORANGE
      **Tsunami flag:** 0
      **Impact:** DYFI reports: 2005 | ShakeMap MMI on land: 7.936 | CDI: 7.9 | Significance: 1790
      **USGS page:** [https://earthquake.usgs.gov/earthquakes/eventpage/us6000u18k](<https://earthquake.usgs.gov/earthquakes/eventpage/us6000u18k>)

      ### Analysis products
      **PAGER:** Alert level: orange | Updated: 2026-11-03T16:39:48.986Z | Review status: automatic | Report: [https://earthquake.usgs.gov/product/losspager/us6000u18k/us/1793723988986/onepager.pdf](<https://earthquake.usgs.gov/product/losspager/us6000u18k/us/1793723988986/onepager.pdf>)
      **ShakeMap:** Max MMI on land: 7.936 | Max PGA on land: 1.043 g | Max PGV on land: 72.998 cm/s | Revision: 11 | Updated: 2026-10-17T02:12:33.463Z | Processed: 2026-10-17T02:10:47.000Z | Review status: automatic | Code version: 4.5.0 | Intensity map: [https://earthquake.usgs.gov/product/shakemap/us6000u18k/us/1792203153463/download/intensity.jpg](<https://earthquake.usgs.gov/product/shakemap/us6000u18k/us/1792203153463/download/intensity.jpg>)
      **DYFI:** Responses: 2005 | Max CDI: 7.9 | Updated: 2026-10-28T02:40:36.371Z | Map: [https://earthquake.usgs.gov/product/dyfi/us6000u18k/us/1793155236371/us6000u18k_ciim.jpg](<https://earthquake.usgs.gov/product/dyfi/us6000u18k/us/1793155236371/us6000u18k_ciim.jpg>)
      **Moment tensor:** Scalar moment: 377000000000000000000 N·m | Derived depth: 13.5 km | Magnitude: 7.7 | Magnitude type: Mww | Double-couple: 0.7789 | Tensor source: us | Updated: 2026-10-09T18:27:59.040Z | Nodal plane 1: strike 25.21°, dip 74.77°, rake -155.3° | Nodal plane 2: strike 288.32°, dip 66.22°, rake -16.68° | Nodal planes from: moment-tensor / source: us / code: us_6000u18k_mww / updated: 2026-10-09T18:27:59.040Z
      **Ground failure:** Landslide alert: orange (aggregate hazard: 56 km², hazard alert: orange, hazard 1-std: 52.88022258612495 to 59.83431358786954 km²; population: 200, population alert: yellow, population 1-std: 181.65789274669797 to 225.895023246377) | Liquefaction alert: orange (aggregate hazard: 880 km², hazard alert: orange, hazard 1-std: 837.404877472123 to 927.9112500600816 km²; population: 49000, population alert: orange, population 1-std: 44984.44954486629 to 53138.377109414636) | Updated: 2026-10-17T02:18:00.720Z | ShakeMap revision: 11 | Rupture warning: true
      **Origin quality:** Azimuthal gap: 45° | Stations used: 108 | Horizontal error: 6.48 km | Depth error: 3.947 km | Depth type: from location | Review status: reviewed | Updated: 2026-10-09T18:27:59.040Z
      **Finite fault:** Model plane (segment 1): length 55 km, width 33.6 km | Segment 1: strike 295°, dip 60°, length 40.2535 km, width 15.8694 km | Segment 2: strike 275°, dip 60°, length 30.3908 km, width 10.4684 km | Segment 3: strike 295°, dip 60°, length 29.7304 km, width 16.8376 km | Peak slip: 11.0582 m | Model top depth: 0.3756443470178592 km | Model magnitude: 7.658392978073394 | Magnitude type: Mw | Review status: reviewed | Updated: 2026-10-22T23:02:57.789Z | Model: [https://earthquake.usgs.gov/product/finite-fault/us6000u18k_1/us/1792710177789/FFM.geojson](<https://earthquake.usgs.gov/product/finite-fault/us6000u18k_1/us/1792710177789/FFM.geojson>)
      **USGS sequence:** Type: sequence | Start: 2026-09-09T17:56:06.036Z | End: 2027-10-27T02:21:23.226Z | Latitude: 7.5532° | Longitude: -80.7496° | Radius: 381.6 km | Review status: reviewed | Updated: 2026-10-26T16:04:26.275Z",
          "type": "text",
        },
      ]
    `);
  });
});

describe('earthquake_get_event — include on the wire', () => {
  it('answers include: [] byte-identically to an omitted include, in one request', async () => {
    const fetchMock = stubDetail('us6000u18k');
    const omitted = await runToolContract(earthquakeGetEvent, { event_id: 'us6000u18k' });
    const empty = await runToolContract(earthquakeGetEvent, {
      event_id: 'us6000u18k',
      include: [],
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(empty)).toBe(JSON.stringify(omitted));
  });

  it('renders each origin’s event ID without substituting a product code', async () => {
    const detail = {
      type: 'Feature',
      id: 'ok2026htgn',
      geometry: { type: 'Point', coordinates: [-97, 35, 4] },
      properties: {
        time: 1000,
        updated: 2000,
        ids: ',us6000srrj,ok2026htgn,',
        products: {
          origin: [
            {
              source: 'ok',
              code: 'ogs2026htgn',
              properties: { eventsource: 'ok', eventsourcecode: '2026htgn' },
            },
            {
              source: 'us',
              code: 'us6000srrj',
              properties: { eventsource: 'us', eventsourcecode: '6000srrj' },
            },
            { source: 'pt', code: 'productOnly', properties: { depth: '100' } },
          ],
        },
      },
    };
    const { urls } = stubUsgsEvent('ok2026htgn', {}, () => Response.json(detail));
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: 'ok2026htgn',
      include: ['origins'],
    });
    expect(urls).toHaveLength(1);
    expect(result.structuredContent).toHaveProperty('origins', [
      { source: 'ok', event_id: 'ok2026htgn', is_preferred: true },
      { source: 'us', event_id: 'us6000srrj', is_preferred: false },
      { source: 'pt', depth_km: 100, is_preferred: false },
    ]);
    const text = JSON.stringify(result.content);
    expect(text).toContain('**ok2026htgn** (source ok, preferred)');
    expect(text).toContain('**us6000srrj** (source us)');
    expect(text).toContain('**origin** (source pt)');
    expect(text).not.toMatch(/ogs2026htgn|productOnly/);
  });

  it('carries every requested group on both surfaces', async () => {
    const { urls } = stubUsgsEvent('ci38457511', {
      'phase-data': 'ci38457511.phase-data.xml',
      // The capture of another event's forecast stands in for this event's file.
      oaf: 'us6000u18k.forecast.json',
    });
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: 'ci38457511',
      include: ['aftershock_forecast', 'arrivals', 'origins', 'magnitudes', 'origins'],
    });
    expect(result.isError).not.toBe(true);
    expect(urls).toHaveLength(3);
    const structured = result.structuredContent as Record<string, unknown> & {
      origins: { event_id: string }[];
      magnitudes: { type: string }[];
      arrivals: { station: string; channel: string }[];
      aftershock_forecast: { windows: { bins: unknown[] }[] };
    };
    expect(Object.keys(structured)).toEqual([
      'event',
      'detail',
      'origins',
      'magnitudes',
      'arrivals',
      'aftershock_forecast',
    ]);
    expect(structured.origins).toHaveLength(5);
    expect(structured.origins[4]).toMatchObject({ source: 'us', event_id: 'iscgem616203758' });
    expect(structured.magnitudes.map((m) => m.type)).toEqual(['Mh', 'Ml', 'Mw', 'Mlr', 'Me']);
    expect(structured.arrivals).toHaveLength(3);
    expect(structured.aftershock_forecast.windows).toHaveLength(4);

    const text = markdown(result);
    for (const origin of structured.origins) expect(text).toContain(`**${origin.event_id}**`);
    for (const magnitude of structured.magnitudes) expect(text).toContain(`**${magnitude.type} `);
    expect(text.match(/^\| CI \| (TOW2|SRT) \| {2}\| H(HZ|NN) \|/gm)).toHaveLength(3);
    expect(text.match(/^\| \d \| [\d.e-]+ \|[^\n|]+\|[^\n|]+\|[^\n|]+\|/gm)).toHaveLength(24);
    expect(text).toContain('| 3 | 109 |');
    expect(text).toContain('| 5 | 21 |');
  });

  it('lists unavailable groups on both surfaces', async () => {
    stubUsgsEvent('us6000m0yg', { 'phase-data': () => new Response('nope', { status: 404 }) });
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: 'us6000m0yg',
      include: ['arrivals', 'aftershock_forecast'],
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      unavailable_includes: [
        { group: 'arrivals', reason: 'fetch_failed' },
        { group: 'aftershock_forecast', reason: 'not_published' },
      ],
    });
    const text = JSON.stringify(result.content);
    expect(text).toContain('- arrivals: fetch_failed');
    expect(text).toContain('- aftershock_forecast: not_published');
  });

  it('distinguishes unread EMSC XML groups from unpublished USGS products', async () => {
    const urls = stubFetch(seismicPortal);
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: '20190706_0000043',
      include: ['pager', 'aftershock_forecast', 'origins'],
    });
    expect(result.isError).not.toBe(true);
    expect(urls.map((url) => url.host + url.pathname)).toEqual([
      'www.seismicportal.eu/fdsnws/event/1/query',
      'www.seismicportal.eu/testimonies-ws/api/search',
    ]);
    expect(Object.keys(result.structuredContent ?? {})).toEqual(['event', 'unavailable_includes']);
    expect(result.structuredContent).toMatchObject({
      unavailable_includes: [
        { group: 'origins', reason: 'not_read_from_source' },
        { group: 'aftershock_forecast', reason: 'not_published' },
        { group: 'pager', reason: 'not_published' },
      ],
    });
    const text = JSON.stringify(result.content);
    expect(text).toContain('- origins: not_read_from_source');
    expect(text).toContain('- aftershock_forecast: not_published');
    expect(text).toContain('- pager: not_published');
  });

  it('carries the pager group on both surfaces with three extra requests', async () => {
    const { urls } = stubUsgsEvent('us6000u18k', { losspager: pagerFiles('us6000u18k') });
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: 'us6000u18k',
      include: ['pager'],
    });
    expect(result.isError).not.toBe(true);
    expect(urls).toHaveLength(4);
    expect(urls.slice(1).every((url) => /\/losspager\/.+\/json\/\w+\.json$/.test(url))).toBe(true);
    expect(Object.keys(result.structuredContent ?? {})).toEqual(['event', 'detail', 'pager']);
    const { pager } = result.structuredContent as {
      pager: {
        fatality: { level: string; bins: { min: number; max: number; probability: number }[] };
        economic: { level: string; bins: { min: number; max: number; probability: number }[] };
        impact: string[];
        exposure: {
          mmi: number[];
          population: number[];
          countries: { country_code: string; population: number[] }[];
        };
      };
    };
    expect([pager.fatality.level, pager.economic.level]).toEqual(['yellow', 'orange']);
    expect(pager.fatality.bins).toHaveLength(7);
    expect(pager.economic.bins).toHaveLength(7);
    expect(pager.economic.bins[3]).toEqual({
      min: 100,
      max: 1000,
      color: 'orange',
      probability: 0.35322181682545284,
    });
    expect(pager.impact).toHaveLength(2);
    expect(pager.exposure.population).toEqual([
      0, 0, 3221021, 1877984, 2595241, 555396, 140964, 11406, 0, 0,
    ]);
    expect(pager.exposure.countries.map((row) => row.country_code)).toEqual([
      'CO',
      'CR',
      'NI',
      'PA',
    ]);
    expect(pager.exposure.countries[2]?.population.every((value) => value === 0)).toBe(true);
    for (const row of pager.exposure.countries) expect(row).not.toHaveProperty('country_name');

    // content[] carries every bracket, the total row, and every country row.
    const lines = markdown(result).split('\n');
    for (const estimate of [pager.fatality, pager.economic]) {
      for (const bin of estimate.bins) {
        expect(lines.some((line) => line.startsWith(`| ${bin.min} | ${bin.max} | `))).toBe(true);
      }
    }
    expect(lines.filter((line) => /^\| \d+ \| \d+ \| \w+ \| [\d.e-]+ \|$/.test(line))).toHaveLength(
      14,
    );
    expect(lines).toContain(`| Total | ${pager.exposure.population.join(' | ')} |`);
    for (const row of pager.exposure.countries) {
      expect(lines).toContain(`| ${row.country_code} | ${row.population.join(' | ')} |`);
    }
    for (const statement of pager.impact) expect(lines).toContain(`- ${statement}`);
  });

  it('explains PAGER region codes on both surfaces without rewriting the rows', async () => {
    stubUsgsEvent('us6000u18k', {
      losspager: {
        ...pagerFiles('us6000u18k'),
        'json/exposures.json': () =>
          Response.json({
            population_exposure: {
              mmi: [7],
              aggregated_exposure: [15],
              country_exposures: [
                { country_code: 'XF', exposure: [1] },
                { country_code: 'EU', exposure: [2] },
                { country_code: 'WU', exposure: [3] },
                { country_code: 'UK', exposure: [4] },
                { country_code: 'GB', exposure: [5] },
                { country_code: '__proto__', exposure: [0] },
              ],
            },
          }),
      },
    });
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: 'us6000u18k',
      include: ['pager'],
    });
    expect(result.isError).not.toBe(true);
    const structured = result.structuredContent as {
      pager: { exposure: { countries: unknown[] } };
    };
    expect(structured.pager.exposure.countries).toEqual([
      { country_code: 'XF', country_name: 'California', population: [1] },
      { country_code: 'EU', country_name: 'Central/Eastern United States', population: [2] },
      { country_code: 'WU', country_name: 'Western United States', population: [3] },
      { country_code: 'UK', country_name: 'Areas assigned to no country', population: [4] },
      { country_code: 'GB', population: [5] },
      { country_code: '__proto__', population: [0] },
    ]);
    const text = markdown(result);
    expect(text).toContain('| Country or region | MMI 7 |');
    expect(text).toContain('| XF (California) | 1 |');
    expect(text).toContain('| EU (Central/Eastern United States) | 2 |');
    expect(text).toContain('| WU (Western United States) | 3 |');
    expect(text).toContain('| UK (Areas assigned to no country) | 4 |');
    expect(text).toContain('| GB | 5 |');
  });

  it('passes output validation when PAGER omits an alert level or a bracket color', async () => {
    const alerts = JSON.parse(fixture('us6000u18k.pager.alerts.json'));
    delete alerts.economic.level;
    delete alerts.fatality.bins[0].color;
    stubUsgsEvent('us6000u18k', {
      losspager: { ...pagerFiles('us6000u18k'), 'json/alerts.json': () => Response.json(alerts) },
    });
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: 'us6000u18k',
      include: ['pager'],
    });
    expect(result.isError).not.toBe(true);
    const { pager } = result.structuredContent as {
      pager: { economic: Record<string, unknown>; fatality: { bins: Record<string, unknown>[] } };
    };
    expect(pager.economic).not.toHaveProperty('level');
    expect(pager.fatality.bins[0]).toEqual({ min: 0, max: 1, probability: 0.11227771547768949 });
    const text = markdown(result);
    expect(text).toContain('Fatality alert: yellow | Economic alert: not published');
    expect(text).toContain('| 0 | 1 |  | 0.11227771547768949 |');
  });

  it('reports pager not_published and fetch_failed on both surfaces, returning the event', async () => {
    stubUsgsEvent('us10003re5');
    const unpublished = await runToolContract(earthquakeGetEvent, {
      event_id: 'us10003re5',
      include: ['pager'],
    });
    expect(unpublished.structuredContent).toMatchObject({
      detail: { losspager: { alert_level: 'orange' } },
      unavailable_includes: [{ group: 'pager', reason: 'not_published' }],
    });
    expect(JSON.stringify(unpublished.content)).toContain(
      '- pager: not_published — no product for this group is published for this event, or its product lacks the files this group reads',
    );

    stubUsgsEvent('us6000u18k', {
      losspager: {
        ...pagerFiles('us6000u18k'),
        'json/exposures.json': () => new Response('', { status: 404 }),
      },
    });
    const failed = await runToolContract(earthquakeGetEvent, {
      event_id: 'us6000u18k',
      include: ['pager'],
    });
    expect(failed.isError).not.toBe(true);
    expect(Object.keys(failed.structuredContent ?? {})).toEqual([
      'event',
      'detail',
      'unavailable_includes',
    ]);
    expect(failed.structuredContent).toMatchObject({
      unavailable_includes: [{ group: 'pager', reason: 'fetch_failed' }],
    });
    const text = JSON.stringify(failed.content);
    expect(text).toContain('- pager: fetch_failed');
    expect(text).not.toContain('### PAGER loss estimates');
  });

  it('rejects an unknown include group without a request', async () => {
    const fetchMock = stubDetail('us6000m0yg');
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: 'us6000m0yg',
      include: ['picks' as 'arrivals'],
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ error: { code: -32602 } });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('earthquake_get_event — at placeholders and magnitude uncertainty (issues #112, #113)', () => {
  /** The content text parsed as CommonMark, one line per rendered list item or paragraph. */
  const renderedLines = (result: { content?: unknown }) => {
    const text = markdown(result);
    return marked
      .parse(text, { async: false, gfm: false })
      .replace(/<[^>]+>/g, '')
      .split('\n');
  };

  it('carries magnitude uncertainty, confidence level, and origin magnitude error on both surfaces', async () => {
    stubUsgsEvent('aka2026ycqcxo', { 'phase-data': 'aka2026ycqcxo.phase-data.xml' });
    const zero = await runToolContract(earthquakeGetEvent, {
      event_id: 'aka2026ycqcxo',
      include: ['origins', 'magnitudes'],
    });
    const structured = zero.structuredContent as {
      origins: Record<string, unknown>[];
      magnitudes: Record<string, unknown>[];
    };
    expect(structured.origins[0]).toMatchObject({ source: 'ak', magnitude_error: 0 });
    expect(structured.magnitudes).toEqual([
      {
        type: 'ML',
        value: 2.7,
        uncertainty: 0,
        station_count: 10,
        agency: 'AK',
        is_preferred: true,
      },
    ]);
    const zeroLines = renderedLines(zero);
    expect(zeroLines).toContain('ML 2.7 (preferred): Uncertainty: 0 | Stations: 10 | Agency: AK');
    expect(
      zeroLines.some((line) => line.includes('Magnitude type: ml | Magnitude error: 0 |')),
    ).toBe(true);

    stubUsgsEvent('us6000m0yg', { 'phase-data': 'us6000m0yg.phase-data.xml' });
    const leveled = await runToolContract(earthquakeGetEvent, {
      event_id: 'us6000m0yg',
      include: ['origins', 'magnitudes'],
    });
    expect(leveled.structuredContent).toMatchObject({
      origins: [{ source: 'us', magnitude_type: 'mb', magnitude_error: 0.085 }],
      magnitudes: [{ type: 'mb', uncertainty: 0.085, confidence_level: 90 }],
    });
    expect(renderedLines(leveled)).toContain(
      'mb 5.1 (preferred): Uncertainty: 0.085 | Confidence level: 90% | Stations: 45 | Evaluation mode: manual | Evaluation status: reviewed | Agency: us',
    );
  });

  it('renders no uncertainty or magnitude error where none is published', async () => {
    stubUsgsEvent('ci38457511', { 'phase-data': 'ci38457511.phase-data.xml' });
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: 'ci38457511',
      include: ['origins', 'magnitudes'],
    });
    const structured = result.structuredContent as {
      origins: Record<string, unknown>[];
      magnitudes: Record<string, unknown>[];
    };
    expect(structured.magnitudes[0]).toEqual({
      type: 'Mh',
      value: 7.1,
      station_count: 0,
      evaluation_mode: 'manual',
      evaluation_status: 'reviewed',
      agency: 'CI',
      is_preferred: false,
    });
    const lines = renderedLines(result);
    expect(lines).toContain(
      'Mh 7.1: Stations: 0 | Evaluation mode: manual | Evaluation status: reviewed | Agency: CI',
    );
    expect(lines.find((line) => line.startsWith('Ml 6.72'))).toContain('Uncertainty: 0.155 |');
    const ptLine = lines.find((line) => line.startsWith('pt19187000'));
    expect(ptLine).toBeDefined();
    expect(ptLine).not.toContain('Magnitude error');
  });

  it('omits the at placeholders from origins and detail.origin on both surfaces', async () => {
    const detail = JSON.parse(fixture('us6000qw60.detail.json'));
    const origins = detail.properties.products.origin;
    // The tsunami center's solution moved first, as if USGS preferred it.
    detail.properties.products.origin = [origins[1], origins[0], origins[2]];
    stubUsgsEvent('us6000qw60', {}, () => Response.json(detail));
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: 'us6000qw60',
      include: ['origins'],
    });
    const structured = result.structuredContent as {
      origins: Record<string, unknown>[];
      detail: { origin?: Record<string, unknown> };
    };
    expect(structured.origins.map((row) => [row.source, row.minimum_distance_deg])).toEqual([
      ['at', undefined],
      ['us', 1.102],
      ['pt', undefined],
    ]);
    for (const key of ['minimum_distance_deg', 'horizontal_error_km', 'depth_error_km']) {
      expect(structured.origins[0]).not.toHaveProperty(key);
    }
    expect(structured.detail.origin).not.toHaveProperty('horizontal_error_km');
    expect(structured.detail.origin).not.toHaveProperty('depth_error_km');

    const lines = renderedLines(result);
    const atLine = lines.find((line) => line.startsWith('at00t06p1k'));
    expect(atLine).toBeDefined();
    expect(atLine).not.toMatch(/Minimum distance|Horizontal error|Depth error/);
    expect(lines.find((line) => line.startsWith('us6000qw60 '))).toContain(
      'Minimum distance: 1.102° | Horizontal error: 6.78 km | Depth error: 1.784 km',
    );
    expect(lines.find((line) => line.startsWith('Origin quality:'))).toContain(
      'Horizontal error: not published | Depth error: not published',
    );
  });
});

describe('earthquake_get_event — moment_tensors on the wire (issue #111)', () => {
  const capture = 'nc72282711.moment-tensors.detail.json';
  /** The list items under the `### Moment tensors` heading, as CommonMark parses them. */
  const tensorItems = (markdown: string) => {
    const tokens = marked.lexer(markdown);
    const heading = tokens.findIndex(
      (token) => token.type === 'heading' && token.text.startsWith('Moment tensors'),
    );
    const list = tokens.slice(heading + 1).find((token) => token.type !== 'space');
    return { heading: tokens[heading], items: (list as Tokens.List | undefined)?.items ?? [] };
  };

  it('carries every contributed tensor on both surfaces with no extra request', async () => {
    const { urls } = stubUsgsEvent('nc72282711', {}, capture);
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: 'nc72282711',
      include: ['moment_tensors'],
    });
    expect(result.isError).not.toBe(true);
    expect(urls).toHaveLength(1);
    const structured = result.structuredContent as {
      moment_tensors: { code: string; is_preferred: boolean }[];
    };
    expect(Object.keys(structured)).toEqual(['event', 'detail', 'moment_tensors']);
    expect(structured.moment_tensors.map(({ code, is_preferred }) => [code, is_preferred])).toEqual(
      [
        ['nc72282711_mt1', true],
        ['us_b000s5tp_mww', false],
        ['usb000s5tp', false],
        ['us_b000s5tp_mwc_gcmt', false],
        ['us_b000s5tp_mwb', false],
        ['us_b000s5tp_mwr_nc', false],
      ],
    );

    const { heading, items } = tensorItems(markdown(result));
    expect(heading).toMatchObject({ depth: 3, text: 'Moment tensors (6, preferred first)' });
    expect(items).toHaveLength(6);
    const html = items.map((item) => marked.parseInline(item.text, { async: false, gfm: false }));
    expect(html[0]).toBe(
      '<strong>moment tensor</strong> (source nc, solution source NC, code nc72282711_mt1, preferred): Derived depth: 11 km | Scalar moment: 1323000000000000000 N·m | Double-couple: 0.87 | Review status: reviewed | Updated: 2017-02-04T11:29:29.900Z',
    );
    expect(html[3]).toBe(
      '<strong>Mwc</strong> (source us, solution source gcmt, code us_b000s5tp_mwc_gcmt): Magnitude: 6.1 | Derived depth: 12 km | Scalar moment: 1700000000000000000 N·m | Double-couple: 0.9896 | Nodal plane 1: strike 247°, dip 84°, rake -12° | Nodal plane 2: strike 338°, dip 78°, rake -174° | Review status: reviewed | Updated: 2014-11-22T02:06:32.000Z',
    );
  });

  it('keeps published tensor text literal through a CommonMark parse', async () => {
    const detail = JSON.parse(fixture(capture));
    const [preferred] = detail.properties.products['moment-tensor'];
    preferred.code = 'a*b_c|[d](https://e.test)';
    preferred.properties['beachball-source'] = '**NC**';
    preferred.properties['derived-magnitude-type'] = '`Mw`';
    stubUsgsEvent('nc72282711', {}, () => Response.json(detail));
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: 'nc72282711',
      include: ['moment_tensors'],
    });
    expect(result.structuredContent).toHaveProperty(
      'moment_tensors.0',
      expect.objectContaining({
        code: 'a*b_c|[d](https://e.test)',
        solution_source: '**NC**',
        magnitude_type: '`Mw`',
      }),
    );
    const [first] = tensorItems(markdown(result)).items;
    const html = marked.parseInline(first?.text ?? '', { async: false, gfm: false });
    expect(html).toContain(
      '<strong>`Mw`</strong> (source nc, solution source **NC**, code a*b_c|[d](https://e.test), preferred)',
    );
  });

  it('reports moment_tensors not_published on an empty EMSC tensor response', async () => {
    const urls = stubFetch(seismicPortal);
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: '20190706_0000043',
      include: ['moment_tensors'],
    });
    expect(urls.map((url) => url.host + url.pathname).sort()).toEqual([
      'www.seismicportal.eu/fdsnws/event/1/query',
      'www.seismicportal.eu/mtws/api/search',
      'www.seismicportal.eu/testimonies-ws/api/search',
    ]);
    expect(result.structuredContent).toMatchObject({
      unavailable_includes: [{ group: 'moment_tensors', reason: 'not_published' }],
    });
    expect(result.structuredContent).not.toHaveProperty('moment_tensors');
    expect(markdown(result)).toContain('- moment_tensors: not_published');
  });
});

describe('earthquake_get_event — USGS text products on the wire (issue #109)', () => {
  const T7ZP = 'us6000t7zp.text-products.detail.json';

  /**
   * Every paragraph a CommonMark parse (or, with `gfm`, a GFM parse) reads from the Markdown,
   * as plain text. A GFM autolink reads as its link text.
   */
  function paragraphs(text: string, gfm = false): string[] {
    const named = new Map([
      ['amp', '&'],
      ['lt', '<'],
      ['gt', '>'],
      ['quot', '"'],
    ]);
    const html = marked.parse(text, { async: false, gfm });
    return [...html.matchAll(/<p>([\s\S]*?)<\/p>/g)].map(([, inner = '']) =>
      inner
        .replace(/<a href="[^"]*">([^<]*)<\/a>/g, '$1')
        .replaceAll('<br>', '\n')
        .replace(
          /&(?:#(\d+)|#x([\da-f]+)|(amp|lt|gt|quot));/gi,
          (entity: string, dec?: string, hex?: string, name?: string) => {
            if (dec !== undefined) return String.fromCodePoint(Number(dec));
            if (hex !== undefined) return String.fromCodePoint(Number.parseInt(hex, 16));
            return named.get(name?.toLowerCase() ?? '') ?? entity;
          },
        ),
    );
  }

  it('keeps literal CDATA in notices, impact and summaries on both surfaces and event detail', async () => {
    const event = JSON.parse(fixture(T7ZP));
    const products = event.properties.products;
    products['general-header'][0].contents[''].bytes = '<![CDATA[<b>note</b>]]>';
    products['impact-text'][0].contents[''] = {
      bytes: '<![CDATA[*damage* &amp; loss]]>',
      contentType: '1',
    };
    products['general-text'][0].contents[''].bytes = '<![CDATA[summary <x>';
    stubUsgsEvent('us6000t7zp', {}, () => Response.json(event));
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: 'us6000t7zp',
      include: ['summary'],
    });
    const detail = {
      notices: [{ text: '<b>note</b>' }],
      observed_impact: { text: '*damage* &amp; loss' },
    };
    expect(result.structuredContent).toMatchObject({ detail, summary: [{ text: 'summary <x>' }] });
    for (const gfm of [false, true]) {
      expect(paragraphs(markdown(result), gfm)).toEqual(
        expect.arrayContaining(['<b>note</b>', '*damage* &amp; loss', 'summary <x>']),
      );
    }
    const resource = await earthquakeEventResource.handler(
      { event_id: 'us6000t7zp' },
      createMockContext({ errors: earthquakeEventResource.errors }),
    );
    expect(resource.detail).toMatchObject(detail);
  });

  it('keeps distinct impact statements and historical links beside an opt-in summary', async () => {
    const event = JSON.parse(fixture(T7ZP));
    const products = event.properties.products;
    const report = (bytes: string, updateTime: number) => ({
      updateTime,
      contents: { '': { bytes, contentType: 'text/plain' } },
    });
    products['impact-text'] = [
      { contents: { '': { url: 'https://example.org/skipped' } } },
      report('40 reported', 2000),
      report('34 *reported*\n[earlier]', 1000),
      report('40 reported', 3000),
    ];
    const bulletin = {
      text: 'Cancellation [4] *literal*',
      url: 'https://example.org/a(b)?x=1&y=2',
    };
    const alert = { text: 'Alert', url: 'http://example.org/alert' };
    const map = { text: 'Map', url: 'https://example.org/map' };
    products['general-link'] = [{ properties: map }];
    products['impact-link'] = [
      { properties: bulletin, source: 'at', updateTime: 4000 },
      { properties: { text: 'Skip', url: '/relative' } },
      { properties: alert },
    ];
    const { urls } = stubUsgsEvent('us6000t7zp', {}, () => Response.json(event));
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: 'us6000t7zp',
      include: ['summary'],
    });
    const detail = {
      observed_impact: {
        text: '40 reported',
        version_updated: '1970-01-01T00:00:02.000Z',
        other_statements: [
          { text: '34 *reported*\n[earlier]', version_updated: '1970-01-01T00:00:01.000Z' },
        ],
      },
      links: [
        { ...bulletin, source: 'at', version_updated: '1970-01-01T00:00:04.000Z' },
        alert,
        map,
      ],
    };
    expect(result.structuredContent).toMatchObject({
      event: { tsunami: 0 },
      detail,
      summary: expect.any(Array),
    });
    expect(urls).toHaveLength(1);
    const text = markdown(result);
    expect(text).toContain('1 of 2** (Updated: 1970-01-01T00:00:02.000Z)');
    expect(text).toContain('2 of 2** (Updated: 1970-01-01T00:00:01.000Z)');
    for (const gfm of [false, true]) {
      expect(paragraphs(text, gfm)).toEqual(
        expect.arrayContaining(['40 reported', '34 *reported*\n[earlier]']),
      );
      const html = marked.parse(text, { async: false, gfm });
      expect(html).toContain(
        '<a href="https://example.org/a(b)?x=1&amp;y=2">Cancellation [4] *literal*</a> (Source: at | Updated: 1970-01-01T00:00:04.000Z)',
      );
      expect(html).toContain('<a href="http://example.org/alert">Alert</a>');
      expect(html).toContain('<a href="https://example.org/map">Map</a>');
      expect(html).not.toContain('/relative');
    }
    const resource = await earthquakeEventResource.handler(
      { event_id: 'us6000t7zp' },
      createMockContext({ errors: earthquakeEventResource.errors }),
    );
    expect(earthquakeEventResource.output!.parse(resource)).toMatchObject({ detail });
    expect(urls).toHaveLength(2);
  });

  it('returns the us6000t7zp notice and observed impact from the event lookup alone', async () => {
    const fetchMock = stubUsgsEvent('us6000t7zp', {}, T7ZP).fetchMock;
    const result = await runToolContract(earthquakeGetEvent, { event_id: 'us6000t7zp' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const { detail } = result.structuredContent as {
      detail: { notices: { text: string }[]; observed_impact: { text: string } };
    };
    expect(detail.notices).toHaveLength(1);
    expect(detail.observed_impact.text).toMatch(/^As of August 24, 2026, at least 6,500 people/);
    const text = markdown(result);
    expect(text).toContain(
      '**USGS notice** (Updated: 2026-07-28T19:02:38.148Z | Review status: Reviewed)',
    );
    expect(text).toContain(
      '**Observed impact (reported, not PAGER estimates)** (Updated: 2026-09-04T15:40:50.040Z)',
    );
    const parsed = paragraphs(text);
    expect(parsed).toContain(detail.notices[0]?.text);
    expect(parsed).toContain(detail.observed_impact.text);
  });

  it('round-trips texts carrying Markdown syntax through a CommonMark parse', async () => {
    const event = JSON.parse(fixture(T7ZP));
    const products = event.properties.products;
    products['general-header'][0].contents[''].bytes =
      '<p>Use <code>*x*</code> and `ticks`, _under_ [a](b) &lt;b&gt; # c</p><ul><li>- d</li><li>1. e</li></ul>';
    products['impact-text'][0].contents[''].bytes =
      '*Bold?* `code` \\ back\r\n\r\n- item\n1. first\n> quote\n  indented #\n#';
    stubUsgsEvent('us6000t7zp', {}, () => Response.json(event));
    const result = await runToolContract(earthquakeGetEvent, { event_id: 'us6000t7zp' });
    const { detail } = result.structuredContent as {
      detail: { notices: { text: string }[]; observed_impact: { text: string } };
    };
    expect(detail.notices[0]?.text).toBe(
      'Use *x* and `ticks`, _under_ [a](b) <b> # c\n\n- - d\n- 1. e',
    );
    expect(detail.observed_impact.text).toBe(
      '*Bold?* `code` \\ back\n\n- item\n1. first\n> quote\n  indented #\n#',
    );
    const parsed = paragraphs(markdown(result));
    expect(parsed).toContain(detail.notices[0]?.text);
    expect(parsed).toContain(detail.observed_impact.text);
  });

  it('keeps a URL that ends a line from swallowing the line break under a GFM parse', async () => {
    const event = JSON.parse(fixture(T7ZP));
    event.properties.products['general-header'][0].contents[''].bytes =
      '<ul><li>See <a href="https://x.test/a">this</a></li><li>Mail ops@x.test or www.x.test.</li></ul>';
    stubUsgsEvent('us6000t7zp', {}, () => Response.json(event));
    const result = await runToolContract(earthquakeGetEvent, { event_id: 'us6000t7zp' });
    const { detail } = result.structuredContent as { detail: { notices: { text: string }[] } };
    const notice = '- See this (https://x.test/a)\n- Mail ops@x.test or www.x.test.';
    expect(detail.notices[0]?.text).toBe(notice);
    expect(paragraphs(markdown(result))).toContain(notice);
    expect(paragraphs(markdown(result), true)).toContain(notice);
  });

  it('returns both us1000778i summaries on include, with no extra request', async () => {
    const fetchMock = stubUsgsEvent('us1000778i').fetchMock;
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: 'us1000778i',
      include: ['summary'],
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const { summary } = result.structuredContent as { summary: { text: string }[] };
    expect(summary).toHaveLength(2);
    expect(summary[0]?.text).toContain(
      'Waiapapa Bay (https://earthquake.usgs.gov/product/general-text/us1000778i-1479838099163/admin/1555365336454/WaiapapaBay-Comparison-lg.jpg)',
    );
    const text = markdown(result);
    expect(text).toContain('### USGS summary (2)');
    expect(text).toContain(
      '**Summary 1 of 2** (Updated: 2019-04-15T21:55:36.454Z | Review status: Reviewed)',
    );
    expect(text).toContain(
      '**Summary 2 of 2** (Updated: 2016-11-13T22:59:25.927Z | Review status: Reviewed)',
    );
    const parsed = paragraphs(text);
    for (const entry of summary) expect(parsed).toContain(entry.text);
  });

  it.each([
    ['an event without a general-text product', 'us6000m0yg'],
    ['an EMSC event', '20190706_0000043'],
  ])('lists summary as not_published for %s', async (_label, eventId) => {
    const usgs = eventId === 'us6000m0yg';
    const urls = usgs ? undefined : stubFetch(seismicPortal);
    const fetchMock = usgs ? stubDetail(eventId) : undefined;
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: eventId,
      include: ['summary'],
    });
    if (fetchMock) expect(fetchMock).toHaveBeenCalledTimes(1);
    if (urls) expect(urls.every((url) => url.hostname === 'www.seismicportal.eu')).toBe(true);
    expect(result.structuredContent).not.toHaveProperty('summary');
    expect(result.structuredContent).toHaveProperty('unavailable_includes', [
      { group: 'summary', reason: 'not_published' },
    ]);
    expect(markdown(result)).toContain('- summary: not_published');
  });
});

describe('earthquake_get_event — EMSC unids (issue #53)', () => {
  it('returns the event earthquake_search_events source=emsc returns, on tool and resource', async () => {
    const urls = stubFetch(seismicPortal);
    const lookup = await runToolContract(earthquakeGetEvent, { event_id: '20190706_0000043' });
    const search = await runToolContract(earthquakeSearchEvents, {
      source: 'emsc',
      start_time: '2019-07-06T03:19:00',
      end_time: '2019-07-06T03:21:00',
      min_magnitude: 6,
    });
    const resource = await earthquakeEventResource.handler(
      earthquakeEventResource.params!.parse({ event_id: '20190706_0000043' }),
      createMockContext({ errors: earthquakeEventResource.errors }),
    );

    expect(lookup.isError).not.toBe(true);
    expect(urls.every((url) => url.hostname === 'www.seismicportal.eu')).toBe(true);
    expect(
      urls.filter(
        (url) => url.pathname === '/fdsnws/event/1/query' && url.searchParams.has('eventid'),
      ),
    ).toHaveLength(2);
    expect(urls.filter((url) => url.pathname === '/testimonies-ws/api/search')).toHaveLength(3);
    expect(Object.keys(lookup.structuredContent ?? {})).toEqual(['event']);
    const { event } = lookup.structuredContent as { event: unknown };
    expect(event).toStrictEqual((search.structuredContent as { events: unknown[] }).events[0]);
    expect(resource).toStrictEqual(lookup.structuredContent);
    expect(lookup.content).toMatchInlineSnapshot(`
      [
        {
          "text": "## M 7.1 - SOUTHERN CALIFORNIA
      **ID:** 20190706_0000043 | **Magnitude:** 7.1 (mw) | **Depth:** 10 km
      **Place:** SOUTHERN CALIFORNIA
      **Event type:** earthquake (certainty: known)
      **Time:** 2019-07-06T03:19:57.8Z | **Updated:** 2019-07-06T03:39:00.0Z
      **Location:** 35.79°, -117.58°
      **Provenance:** Status: not published by source | Catalog: EMSC-RTS | Agency: EMSC
      **PAGER Alert:** Not computed
      **Tsunami flag:** not published by source
      **Impact:** Not reported: DYFI felt reports, ShakeMap MMI on land, CDI, significance

      ### Analysis products
      _No projected analysis fields are available for this event; this does not imply zero impact._",
          "type": "text",
        },
      ]
    `);
  });

  it.each([
    // An unknown unid: SeismicPortal answers 204 with an empty body.
    ['20190706_9999999', 'www.seismicportal.eu', () => new Response(null, { status: 204 })],
    // A six-digit sequence is not the unid shape, so USGS answers it — with a 404.
    ['20190706_000043', 'earthquake.usgs.gov', () => new Response('', { status: 404 })],
  ])(
    'returns not_found for %s with a recovery naming both ID shapes',
    async (event_id, host, answer) => {
      const urls = stubFetch(answer);
      const result = await runToolContract(earthquakeGetEvent, { event_id });
      expect(urls.map((url) => url.hostname)).toEqual([host]);
      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.NotFound,
          data: { reason: 'not_found', recovery: { hint: recovery('not_found') } },
        },
      });
      expect(recovery('not_found')).toContain('"us6000sznj"');
      expect(recovery('not_found')).toContain('"20190706_0000043"');
      expect(JSON.stringify(result.content)).toContain('20190706_0000043');
      await expect(
        earthquakeEventResource.handler(
          { event_id },
          createMockContext({ errors: earthquakeEventResource.errors }),
        ),
      ).rejects.toMatchObject({ data: { reason: 'not_found' } });
    },
  );

  it.each([
    [
      'source_unavailable',
      JsonRpcErrorCode.ServiceUnavailable,
      () => new Response('', { status: 503 }),
    ],
    ['source_timeout', JsonRpcErrorCode.Timeout, hang],
  ] as const)('maps a failing SeismicPortal lookup to %s', async (reason, code, answer) => {
    vi.useFakeTimers();
    const urls = stubFetch(answer);
    const pending = runToolContract(earthquakeGetEvent, { event_id: '20190706_0000043' });
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(urls.length).toBeGreaterThan(1);
    expect(urls.every((url) => url.hostname === 'www.seismicportal.eu')).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { code, data: { reason, retryable: true, recovery: { hint: recovery(reason) } } },
    });
    expect(JSON.stringify(result.content)).toContain('Recovery:');
  });
});

describe('earthquake_get_event — finite-fault models on every surface (issue #108)', () => {
  it('marks dimensions as unknown when USGS gives only a segment area', async () => {
    const event = JSON.parse(fixture('us6000slss.detail.json'));
    event.properties.products['finite-fault'] = [
      { properties: { segments: '1', 'subfault-1-area': '24' } },
    ];
    stubUsgsEvent('us6000slss', {}, () => Response.json(event));
    const result = await runToolContract(earthquakeGetEvent, { event_id: 'us6000slss' });
    expect(result.structuredContent).toMatchObject({
      detail: { finite_fault: { segments: [{}] } },
    });
    expect(markdown(result)).toContain('Segment 1: angles and dimensions unknown');
  });

  it('ends each model at its last numbered segment on the tool and resource', async () => {
    const event = JSON.parse(fixture('us6000slss.detail.json'));
    for (const model of event.properties.products['finite-fault']) model.properties.segments = '4';
    stubUsgsEvent('us6000slss', {}, () => Response.json(event));
    const result = await runToolContract(earthquakeGetEvent, { event_id: 'us6000slss' });
    const expected = {
      segments: [{ strike: 199.6996 }],
      other_models: [{ segments: [{ strike: 11.5427 }] }],
    };
    expect(result.structuredContent).toMatchObject({ detail: { finite_fault: expected } });
    const text = markdown(result);
    expect(text).toContain('Segment 1: strike 199.6996°');
    expect(text).toContain('Segment 1: strike 11.5427°');
    expect(text).not.toContain('Segment 2:');
    const resource = await earthquakeEventResource.handler(
      { event_id: 'us6000slss' },
      createMockContext({ errors: earthquakeEventResource.errors }),
    );
    expect(resource.detail?.finite_fault).toMatchObject(expected);
  });

  it('carries both us6000slss models on structuredContent, content[], and the resource', async () => {
    const { urls } = stubUsgsEvent('us6000slss');
    const result = await runToolContract(earthquakeGetEvent, { event_id: 'us6000slss' });
    expect(result.isError).not.toBe(true);
    const { detail } = result.structuredContent as {
      detail: { finite_fault: { other_models: unknown[] } };
    };
    expect(detail.finite_fault).toMatchObject({
      plane_length_km: 103.125,
      plane_width_km: 108.2433,
      max_slip_m: 1.0241,
      other_models: [{ code: 'us6000slss_2', max_slip_m: 1.1665, segments: [{ strike: 11.5427 }] }],
    });

    const resource = await earthquakeEventResource.handler(
      earthquakeEventResource.params!.parse({ event_id: 'us6000slss' }),
      createMockContext({ errors: earthquakeEventResource.errors }),
    );
    expect(resource.detail?.finite_fault).toStrictEqual(detail.finite_fault);
    expect(urls).toHaveLength(2);

    const html = marked.parse(markdown(result), { async: false });
    expect(html).toContain(
      '<strong>Finite fault:</strong> Model plane (segment 1): length 103.125 km, width 108.2433 km | Segment 1: strike 199.6996°, dip 58.609°, length 57.1476 km, width 49.0934 km | Peak slip: 1.0241 m | Model top depth: 5.74 km | Model magnitude: 7.407 | Magnitude type: Mw | Review status: reviewed | Updated: 2026-04-02T02:10:32.508Z | Model: <a href="https://earthquake.usgs.gov/product/finite-fault/us6000slss_1/us/1775095832508/FFM.geojson">',
    );
    expect(html).toContain(
      '<strong>Other finite-fault model:</strong> Code: us6000slss_2 | Model plane (segment 1): length 103.125 km, width 113.4375 km | Segment 1: strike 11.5427°, dip 31.6506°, length 43.144 km, width 62.7218 km | Peak slip: 1.1665 m | Model top depth: 4.2454 km | Model magnitude: 7.4087 | Magnitude type: Mw | Review status: reviewed | Updated: 2026-04-02T02:08:59.998Z | Model: <a href="https://earthquake.usgs.gov/product/finite-fault/us6000slss_2/us/1775095739998/FFM.geojson">',
    );
  });
});

describe('earthquake_get_event — associated network IDs (issue #53)', () => {
  it('resolves the alias us70004bn0 to ci38457511 and lists the other IDs on both surfaces', async () => {
    const { urls } = stubUsgsEvent('us70004bn0', {}, 'ci38457511.detail.json');
    const result = await runToolContract(earthquakeGetEvent, { event_id: 'us70004bn0' });
    expect(urls).toHaveLength(1);
    expect(result.structuredContent).toMatchObject({
      event: {
        id: 'ci38457511',
        associated_ids: ['us70004bn0', 'at00pu7alg', 'pt19187000', 'iscgem616203758'],
      },
    });
    expect((result.content as { text: string }[])[0]?.text.split('\n')).toContain(
      '**Associated IDs:** us70004bn0, at00pu7alg, pt19187000, iscgem616203758',
    );
  });
});

describe('earthquake_get_event — USGS event page URLs on the wire (issue #83)', () => {
  it.each([
    'https://earthquake.usgs.gov/earthquakes/eventpage/us70004bn0/executive',
    'earthquake.usgs.gov/earthquakes/eventpage/us70004bn0/dyfi/intensity?x=1#y',
  ])('resolves an alias inside USGS URL %s on both tool and resource', async (urlInput) => {
    const { urls } = stubUsgsEvent('us70004bn0', {}, 'ci38457511.detail.json');

    const toolResult = await runToolContract(earthquakeGetEvent, { event_id: urlInput });
    expect(toolResult.isError).not.toBe(true);
    expect(toolResult.structuredContent).toMatchObject({ event: { id: 'ci38457511' } });

    const resourceParams = earthquakeEventResource.params!.parse({
      event_id: encodeURIComponent(urlInput),
    });
    const resourceResult = await earthquakeEventResource.handler(
      resourceParams,
      createMockContext({ errors: earthquakeEventResource.errors }),
    );
    expect(resourceResult.event.id).toBe('ci38457511');
    expect(urls).toHaveLength(2);
    expect(urls.every((url) => url.includes('eventid=us70004bn0'))).toBe(true);
  });

  it('rejects invalid USGS URLs locally as InvalidParams with zero upstream requests', async () => {
    const fetchMock = stubDetail('ci38457511');
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: 'https://earthquake.usgs.gov/earthquakes/eventpage/20190706_0000043',
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.InvalidParams,
        data: { reason: 'invalid_arguments' },
      },
    });
    const structuredError = (result.structuredContent as { error: { message: string } }).error;
    expect(structuredError.message).toContain(
      'https://earthquake.usgs.gov/earthquakes/eventpage/<id>',
    );
    const html = marked.parse((result.content as { text: string }[])[0]!.text, {
      async: false,
      gfm: false,
    });
    expect(html).toContain('https://earthquake.usgs.gov/earthquakes/eventpage/&lt;id&gt;');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('preserves zero-exposure ground_failure estimates and omits "None" 1-std on both surfaces (issue #85)', async () => {
    const event = JSON.parse(fixture('us6000u18k.detail.json'));
    event.properties.products['ground-failure'] = [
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
    ];
    stubUsgsEvent('us6000u18k', {}, () => Response.json(event));

    const result = await runToolContract(earthquakeGetEvent, { event_id: 'us6000u18k' });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      detail: {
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
      },
    });
    const gf = (
      result.structuredContent as {
        detail: { ground_failure: { landslide: object; liquefaction: object } };
      }
    ).detail.ground_failure;
    expect(gf.landslide).not.toHaveProperty('hazard_1std');
    expect(gf.landslide).not.toHaveProperty('population_1std');
    expect(gf.liquefaction).not.toHaveProperty('hazard_1std');
    expect(gf.liquefaction).not.toHaveProperty('population_1std');

    const text = (result.content as { text: string }[])[0]!.text;
    expect(text).not.toContain('hazard 1-std');
    expect(text).toContain(
      '**Ground failure:** Landslide alert: green (aggregate hazard: 0 km², hazard alert: green; population: 0, population alert: green) | Liquefaction alert: green (aggregate hazard: 0 km², hazard alert: green; population: 0, population alert: green)',
    );
  });

  it('renders the modeled hazard area and range in km² for both hazards (issue #88)', async () => {
    stubUsgsEvent('us6000u18k');
    const result = await runToolContract(earthquakeGetEvent, { event_id: 'us6000u18k' });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      detail: {
        ground_failure: {
          landslide: { aggregate_hazard: 56, hazard_1std: [52.88022258612495, 59.83431358786954] },
          liquefaction: {
            aggregate_hazard: 880,
            hazard_1std: [837.404877472123, 927.9112500600816],
          },
        },
      },
    });
    const text = (result.content as { text: string }[])[0]!.text;
    expect(text).toContain(
      'aggregate hazard: 56 km², hazard alert: orange, hazard 1-std: 52.88022258612495 to 59.83431358786954 km²',
    );
    expect(text).toContain(
      'aggregate hazard: 880 km², hazard alert: orange, hazard 1-std: 837.404877472123 to 927.9112500600816 km²',
    );
  });

  it('keeps each published event or detail qualifier independently (issues #90 and #91)', async () => {
    const event = JSON.parse(fixture('us6000u18k.detail.json'));
    Object.assign(event.properties, {
      gap: null,
      nst: 0,
      dmin: 0,
      rms: 'invalid',
      types: ',general-header,,origin,',
    });
    event.properties.products.shakemap = [
      {
        updateTime: 'malformed',
        properties: {
          version: '1.5',
          'review-status': 1,
          reviewstatus: 'Reviewed',
          'process-timestamp': '2026-02-30T17:20:56Z',
        },
      },
      { updateTime: 1791570479040, properties: { version: '7' } },
    ];
    event.properties.products['ground-failure'] = [
      {
        updateTime: 1791570479040,
        properties: { 'rupture-warning': 'False', 'shakemap-version': 'unpublished' },
      },
    ];
    const { urls } = stubUsgsEvent('us6000u18k', {}, () => Response.json(event));
    const result = await runToolContract(earthquakeGetEvent, { event_id: 'us6000u18k' });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      event: {
        num_stations_used: 0,
        minimum_distance_deg: 0,
        product_types: ['general-header', 'origin'],
      },
      detail: {
        ground_failure: { version_updated: '2026-10-09T18:27:59.040Z', rupture_warning: false },
      },
    });
    expect(result.structuredContent).not.toHaveProperty('event.azimuthal_gap_deg');
    expect(result.structuredContent).not.toHaveProperty('event.standard_error_s');
    expect(result.structuredContent).toHaveProperty('detail.shakemap', {
      review_status: 'Reviewed',
    });
    expect(result.structuredContent).not.toHaveProperty('detail.ground_failure.shakemap_version');
    const text = (result.content as { text: string }[])[0]!.text;
    expect(text).toContain('**Location quality:** Stations used: 0 | Nearest station: 0°');
    expect(text).toContain('**USGS products:** general-header, origin');
    expect(text).toContain('Rupture warning: false');
    expect(text).toContain('Review status: Reviewed');
    expect(text).not.toContain(' | Revision: 7');
    expect(text).not.toContain(' | Processed:');
    expect(urls).toHaveLength(1);
  });

  it.each([true, false])(
    'attributes fallback planes to their actual product (preferred tensor exists: %s)',
    async (hasTensor) => {
      const event = JSON.parse(fixture('us6000u18k.detail.json'));
      const products = event.properties.products;
      const fullPlaneProduct = products['moment-tensor'][0];
      products['moment-tensor'] = hasTensor ? [{ updateTime: 1791570479040 }] : [];
      products['focal-mechanism'] = [
        { properties: { 'nodal-plane-1-strike': '0' } },
        { ...fullPlaneProduct, updateTime: 1791570480000 },
      ];
      const { urls } = stubUsgsEvent('us6000u18k', {}, () => Response.json(event));
      const result = await runToolContract(earthquakeGetEvent, { event_id: 'us6000u18k' });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toHaveProperty('detail.moment_tensor.nodal_planes_from', {
        product: 'focal-mechanism',
        source: 'us',
        code: 'us_6000u18k_mww',
        version_updated: '2026-10-09T18:28:00.000Z',
      });
      const text = (result.content as { text: string }[])[0]!.text;
      expect(text).toContain(
        'Nodal planes from: focal-mechanism / source: us / code: us_6000u18k_mww / updated: 2026-10-09T18:28:00.000Z',
      );
      if (hasTensor) {
        expect(result.structuredContent).toHaveProperty(
          'detail.moment_tensor.version_updated',
          '2026-10-09T18:27:59.040Z',
        );
        expect(text).toMatch(/\*\*Moment tensor:\*\*[^\n]+Updated: 2026-10-09T18:27:59\.040Z/);
      } else {
        expect(result.structuredContent).not.toHaveProperty('detail.moment_tensor.version_updated');
        expect(text).toContain('**Focal mechanism:**');
      }
      expect(urls).toHaveLength(1);
    },
  );
});

describe('earthquake_get_event — dyfi_places and pager_version on the wire (issues #84, #86)', () => {
  it('keeps suspect reports in the place table when both summary counts are absent', async () => {
    const detail = JSON.parse(fixture('us6000u18k.detail.json'));
    delete detail.properties.felt;
    delete detail.properties.products.dyfi[0].properties['num-responses'];
    stubUsgsEvent(
      'us6000u18k',
      { dyfi: () => new Response('"00926",5.5,3,20,18.3,-66.0,1,,"San Juan","PR"') },
      () => Response.json(detail),
    );
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: 'us6000u18k',
      include: ['dyfi_places'],
    });
    expect(result.structuredContent).toMatchObject({
      event: { felt: null },
      dyfi_places: { response_count: 3, places: [{ responses: 3, suspect: true }] },
    });
    expect(result.structuredContent).not.toHaveProperty('detail.dyfi.responses');
    expect(JSON.stringify(result.content)).toContain('Not reported: DYFI felt reports');
  });

  it('returns dyfi_places on both surfaces for us6000u18k and preserves jsonBlock fallback on newlines', async () => {
    const { urls } = stubUsgsEvent('us6000u18k', {
      dyfi: { 'cdi_zip.txt': 'us6000u18k.cdi_zip.txt' },
    });
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: 'us6000u18k',
      include: ['dyfi_places'],
    });
    expect(result.isError).not.toBe(true);
    expect(urls).toHaveLength(2);
    expect(result.structuredContent).toMatchObject({
      dyfi_places: {
        place_count: 7,
        response_count: 17,
        places: [
          { place: 'Macaracas, Los Santos, Panama', cdi: 7.9, responses: 1, distance_km: 29 },
          { place: 'Atencingo, Puebla, Mexico', cdi: 7.9 },
          { place: 'Cerro Sombrero, Ngöbe Buglé, Panama', cdi: 7.6 },
          { place: 'Las Minas, Herrera, Panama', cdi: 7.5 },
          { place: 'Port Isabel, TX 78578', cdi: 6.1 },
          { place: 'San Juan, PR 00926', cdi: 4.7 },
          { place: 'Dorado, PR 00646', cdi: 4.1 },
        ],
      },
    });
    const md = (result.content as { text: string }[])[0]!.text;
    expect(md).toContain(
      '### DYFI intensities by place (places: 7, reports: 17, highest CDI first)',
    );
    expect(md).toContain(
      '| Macaracas, Los Santos, Panama | 7.9 | 1 | 29 | 7.73 | -80.54 | 0.33 |  |',
    );
    expect(md).toContain('| San Juan, PR 00926 | 4.7 | 2 | 1988 | 18.3469 | -66.06 | 0.32 |  |');

    // Multiline place name falls back to a parsed JSON block.
    stubUsgsEvent('us6000u18k', {
      dyfi: {
        'cdi_zip.txt': () =>
          new Response(
            '# Columns: h\n"Line 1\nLine 2::Reg::Ctry",5.0,1,10,1.0,2.0,0,0.1,"Line 1\nLine 2","",id1\n',
          ),
      },
    });
    const multiline = await runToolContract(earthquakeGetEvent, {
      event_id: 'us6000u18k',
      include: ['dyfi_places'],
    });
    expect(multiline.isError).not.toBe(true);
    expect(multiline.structuredContent).toHaveProperty('dyfi_places.response_count', 1);
    const blocks = marked
      .lexer((multiline.content as { text: string }[])[0]!.text)
      .filter((token): token is Tokens.Code => token.type === 'code');
    expect(blocks.map(({ lang }) => lang)).toEqual(['json']);
    expect(JSON.parse(blocks[0]!.text)).toEqual(
      (multiline.structuredContent as { dyfi_places: unknown }).dyfi_places,
    );
  });

  it('returns pager_version="first" and "all" on both surfaces and keeps detail.losspager on latest', async () => {
    const tjl2Default = () => {
      const sup = JSON.parse(fixture('us6000tjl2.superseded.json'));
      sup.properties.products.losspager = [sup.properties.products.losspager[0]];
      return Response.json(sup);
    };

    stubUsgsEvent(
      'us6000tjl2',
      {
        losspager: {
          'json/alerts.json': 'us6000tjl2.v7-first.alerts.json',
          'json/exposures.json': 'us6000tjl2.v7-first.exposures.json',
          'json/comments.json': () => Response.json({ impact1: 'Orange alert.' }),
        },
      },
      tjl2Default,
      'us6000tjl2.superseded.json',
    );
    const firstRes = await runToolContract(earthquakeGetEvent, {
      event_id: 'us6000tjl2',
      include: ['pager'],
      pager_version: 'first',
    });
    expect(firstRes.isError).not.toBe(true);
    expect(firstRes.structuredContent).toMatchObject({
      detail: {
        losspager: { alert_level: 'red', version_updated: '2026-09-07T22:58:35.886Z' },
      },
      pager: {
        version_updated: '2026-08-10T13:23:23.447Z',
        alert_level: 'orange',
        fatality: { level: 'orange' },
        economic: { level: 'orange' },
      },
    });
    const firstMd = (firstRes.content as { text: string }[])[0]!.text;
    expect(firstMd).toContain('Alert level: orange | Version updated: 2026-08-10T13:23:23.447Z');

    const { urls: allUrls } = stubUsgsEvent(
      'us6000tjl2',
      {},
      tjl2Default,
      'us6000tjl2.superseded.json',
    );
    const allRes = await runToolContract(earthquakeGetEvent, {
      event_id: 'us6000tjl2',
      include: ['pager'],
      pager_version: 'all',
    });
    expect(allRes.isError).not.toBe(true);
    expect(allUrls).toHaveLength(2);
    expect(allRes.structuredContent).not.toHaveProperty('pager');
    const versions = (allRes.structuredContent as { pager_versions: { alert_level: string }[] })
      .pager_versions;
    expect(versions).toHaveLength(10);
    expect(versions[0]).toEqual({
      version_updated: '2026-08-10T12:57:44.943Z',
      alert_level: 'pending',
    });
    expect(versions[2]).toEqual({
      version_updated: '2026-08-10T13:23:23.447Z',
      alert_level: 'orange',
    });
    expect(versions[9]).toEqual({
      version_updated: '2026-09-07T22:58:35.886Z',
      alert_level: 'red',
    });
    const allMd = (allRes.content as { text: string }[])[0]!.text;
    expect(allMd).toContain('### PAGER version history (10, oldest first)');
    expect(allMd).toContain('| 2026-08-10T12:57:44.943Z | pending |');
    expect(allMd).toContain('| 2026-09-07T22:58:35.886Z | red |');
  });

  it('rejects pager_version without pager in include locally with invalid_pager_version and zero requests', async () => {
    const fetchMock = stubDetail('us6000u18k');
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: 'us6000u18k',
      include: ['dyfi_places'],
      pager_version: 'first',
    });
    expect(result.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.ValidationError,
        data: {
          reason: 'invalid_pager_version',
          retryable: false,
          recovery: { hint: recovery('invalid_pager_version') },
        },
      },
    });
  });

  it('reports pager and dyfi_places as not_published for EMSC unids even with pager_version set', async () => {
    const urls = stubFetch(seismicPortal);
    const result = await runToolContract(earthquakeGetEvent, {
      event_id: '20190706_0000043',
      include: ['pager', 'dyfi_places'],
      pager_version: 'all',
    });
    expect(result.isError).not.toBe(true);
    expect(urls.map((u) => u.host + u.pathname)).toEqual([
      'www.seismicportal.eu/fdsnws/event/1/query',
      'www.seismicportal.eu/testimonies-ws/api/search',
    ]);
    expect(result.structuredContent).toMatchObject({
      unavailable_includes: [
        { group: 'pager', reason: 'not_published' },
        { group: 'dyfi_places', reason: 'not_published' },
      ],
    });
  });
});

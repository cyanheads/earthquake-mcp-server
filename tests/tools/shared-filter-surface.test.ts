/**
 * @fileoverview Tests for the filter surface earthquake_search_events and earthquake_count_events share —
 * the extracted validators (issue #32), FDSN timestamp validation and normalization (#29),
 * the alert-level minimum (#31), the bounding box (#37), the intensity filters (#65), the
 * invariant tying every queryEcho entry to a parameter the adapter actually sent, and the
 * notice naming a type value USGS does not list (#66).
 * @module tests/tools/shared-filter-surface.test
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { z } from '@cyanheads/mcp-ts-core';
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { marked } from 'marked';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { earthquakeCountEvents } from '@/mcp-server/tools/definitions/earthquake-count-events.tool.js';
import { earthquakeSearchEvents } from '@/mcp-server/tools/definitions/earthquake-search-events.tool.js';
import { earthquakeFilterFields } from '@/mcp-server/tools/query-params.js';
import { type EarthquakeEventOutput, renderQueryEcho } from '@/mcp-server/tools/schemas.js';
import {
  emscMagnitudeCaseNotice,
  renderNotice,
  unlistedEventTypeListNotice,
  unlistedValueNotice,
  unlistedValueSentences,
} from '@/mcp-server/tools/vocabulary-notice.js';
import * as emscModule from '@/services/emsc/emsc-service.js';
import { EmscService } from '@/services/emsc/emsc-service.js';
import type { EarthquakeQueryParams, UsgsVocabulary } from '@/services/usgs/types.js';
import * as usgsModule from '@/services/usgs/usgs-service.js';
import { UsgsService } from '@/services/usgs/usgs-service.js';
import { fixture } from '../helpers/usgs-fetch-stub.js';

const SHARED_FIELDS = Object.keys(earthquakeFilterFields);

const minimalEvent: EarthquakeEventOutput = {
  id: 'us1234567',
  title: 'M 3.0 - Test Region',
  magnitude: 3.0,
  magnitude_type: 'ml',
  time: '2026-01-01T00:00:00.000Z',
  updated: '2026-01-01T00:10:00.000Z',
  place: 'Test Region',
  latitude: 0.0,
  longitude: 0.0,
  depth_km: 10,
  felt: null,
  cdi: null,
  mmi: null,
  alert: null,
  tsunami: 0,
  significance: null,
  status: 'reviewed',
};

/** Both tools, so every shared-surface assertion below runs against each of them. */
const tools = [
  { name: 'earthquakeSearchEvents', tool: earthquakeSearchEvents },
  { name: 'earthquakeCountEvents', tool: earthquakeCountEvents },
] as const;

// --- Schema-level: the shared validators reach both tools identically -------------------

describe('shared filter surface — bounds are identical across both tools (issue #32)', () => {
  it('emits byte-identical JSON Schema for every shared field, descriptions aside', () => {
    const shapeOf = (tool: typeof earthquakeSearchEvents | typeof earthquakeCountEvents) => {
      const emitted = z.toJSONSchema(tool.input, { io: 'input' }) as {
        properties: Record<string, Record<string, unknown>>;
      };
      return Object.fromEntries(
        SHARED_FIELDS.map((field) => {
          const { description: _description, ...constraints } = emitted.properties[field] ?? {};
          return [field, constraints];
        }),
      );
    };

    expect(shapeOf(earthquakeSearchEvents)).toEqual(shapeOf(earthquakeCountEvents));
    // Guard the guard: a typo in SHARED_FIELDS would make the comparison vacuous.
    expect(SHARED_FIELDS).toContain('radius_km');
    expect(Object.keys(shapeOf(earthquakeSearchEvents))).toHaveLength(23);
  });

  it('publishes a readable pattern for the date fields so a caller can self-correct', () => {
    const emitted = z.toJSONSchema(earthquakeSearchEvents.input, { io: 'input' }) as {
      properties: Record<string, { pattern?: string }>;
    };
    for (const field of ['start_time', 'end_time', 'updated_after']) {
      expect(emitted.properties[field]?.pattern).toContain('\\d{4}');
    }
  });
});

describe.each(tools)('$name — start_time / end_time validation (issue #29)', ({ tool }) => {
  it.each(['2020-03-05', '2020-3-5', '2026-05-23T00:00:00', '2020-03-05T00:00:00.000Z', '2020'])(
    'accepts the recoverable form %s',
    (value) => {
      expect(tool.input.parse({ start_time: value }).start_time).toBe(value);
      expect(tool.input.parse({ end_time: value }).end_time).toBe(value);
      expect(tool.input.parse({ updated_after: value }).updated_after).toBe(value);
    },
  );

  it('accepts a calendar-invalid but digit-shaped date for handler validation', () => {
    expect(tool.input.parse({ start_time: '2026-13-45' }).start_time).toBe('2026-13-45');
  });

  it.each([
    '',
    '03/05/2020',
    'NaN-NaN-NaNT00:00:00.000Z',
    'last tuesday',
    '[object Object]T00:00:00',
  ])('rejects %s locally, naming the field and the accepted format', (value) => {
    for (const field of ['start_time', 'end_time', 'updated_after'] as const) {
      const result = tool.input.safeParse({ [field]: value });
      expect(result.success).toBe(false);
      const issue = result.error?.issues[0];
      expect(issue?.path).toEqual([field]);
      expect(issue?.message).toContain('ISO 8601');
    }
  });

  it('rejects an empty start_time and end_time supplied together', () => {
    expect(tool.input.safeParse({ start_time: '', end_time: '' }).success).toBe(false);
  });
});

describe.each(tools)('$name — filter bounds (issue #32)', ({ tool }) => {
  it('rejects a blank or whitespace-only event_type but keeps a real one working', () => {
    expect(tool.input.safeParse({ event_type: '' }).success).toBe(false);
    expect(tool.input.safeParse({ event_type: '   ' }).success).toBe(false);
    expect(tool.input.parse({ event_type: 'quarry blast' }).event_type).toBe('quarry blast');
  });

  it('bounds depth to the documented -100..1000 km envelope', () => {
    expect(tool.input.parse({ min_depth_km: -100 }).min_depth_km).toBe(-100);
    expect(tool.input.parse({ max_depth_km: 1000 }).max_depth_km).toBe(1000);
    expect(() => tool.input.parse({ min_depth_km: -100.1 })).toThrow();
    expect(() => tool.input.parse({ max_depth_km: 1000.1 })).toThrow();
  });

  it('caps radius_km at the ceiling USGS actually enforces', () => {
    expect(tool.input.parse({ radius_km: 20001.6 }).radius_km).toBe(20001.6);
    expect(() => tool.input.parse({ radius_km: 20001.7 })).toThrow();
  });

  it.each(['min_mmi', 'min_cdi'] as const)(
    'bounds %s to the 1–12 intensity scale (issue #65)',
    (field) => {
      for (const value of [1, 6.5, 12])
        expect(tool.input.parse({ [field]: value })[field]).toBe(value);
      // USGS reads 0 as "has a ShakeMap / DYFI" and answers -1, 12.5, and 13 with HTTP 400.
      for (const value of [0, -1, 12.5, 13]) {
        const result = tool.input.safeParse({ [field]: value });
        expect(result.success, `${field}=${value}`).toBe(false);
        expect(result.error?.issues[0]?.path).toEqual([field]);
      }
    },
  );

  it('round-trips a literal zero on every filter that admits one', () => {
    const parsed = tool.input.parse({
      latitude: 0,
      longitude: 0,
      radius_km: 0,
      min_depth_km: 0,
      min_significance: 0,
      min_latitude: 0,
      min_longitude: 0,
      max_longitude: 0,
    });
    expect(parsed).toMatchObject({
      latitude: 0,
      longitude: 0,
      radius_km: 0,
      min_depth_km: 0,
      min_significance: 0,
      min_latitude: 0,
      min_longitude: 0,
      max_longitude: 0,
    });
  });
});

describe.each(tools)('$name — bounding-box bounds (issue #37)', ({ tool }) => {
  it.each(['min_latitude', 'max_latitude', 'min_longitude', 'max_longitude'] as const)(
    'accepts %s on its own — each edge is independently optional',
    (field) => {
      expect(tool.input.parse({ [field]: 12.5 })[field]).toBe(12.5);
    },
  );

  it('bounds latitude to ±90 and longitude to ±360', () => {
    expect(tool.input.parse({ min_latitude: -90, max_latitude: 90 })).toMatchObject({
      min_latitude: -90,
      max_latitude: 90,
    });
    expect(tool.input.parse({ min_longitude: -360, max_longitude: 360 })).toMatchObject({
      min_longitude: -360,
      max_longitude: 360,
    });
    expect(() => tool.input.parse({ min_latitude: -90.1 })).toThrow();
    expect(() => tool.input.parse({ max_latitude: 90.1 })).toThrow();
    expect(() => tool.input.parse({ min_longitude: -360.1 })).toThrow();
    expect(() => tool.input.parse({ max_longitude: 360.1 })).toThrow();
  });

  it('accepts an extended-range antimeridian box', () => {
    expect(tool.input.parse({ min_longitude: 170, max_longitude: 190 })).toMatchObject({
      min_longitude: 170,
      max_longitude: 190,
    });
  });
});

// --- Handler-level ---------------------------------------------------------------------

describe('shared filter surface — handler behavior', () => {
  let mockUsgsSearch: ReturnType<typeof vi.fn>;
  let mockUsgsCount: ReturnType<typeof vi.fn>;
  let mockEmscSearch: ReturnType<typeof vi.fn>;
  let mockEmscCount: ReturnType<typeof vi.fn>;
  let usgsAccessor: ReturnType<typeof vi.spyOn>;
  let emscAccessor: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    // Fresh accessor spies each test: a leaked call count from a previous case would
    // make the "no service was resolved" assertions below report the wrong test's work.
    vi.restoreAllMocks();
    mockUsgsSearch = vi.fn().mockResolvedValue({ events: [minimalEvent], count: 1 });
    mockUsgsCount = vi
      .fn()
      .mockResolvedValue({ count: 12, maxAllowed: 20000, exceedsLimit: false });
    mockEmscSearch = vi.fn().mockResolvedValue({ events: [minimalEvent], count: 1 });
    mockEmscCount = vi.fn().mockResolvedValue({ count: 7, maxAllowed: null, exceedsLimit: false });
    usgsAccessor = vi.spyOn(usgsModule, 'getUsgsService').mockReturnValue({
      searchEvents: mockUsgsSearch,
      countEvents: mockUsgsCount,
      getVocabulary: async () => vocabulary,
    } as unknown as usgsModule.UsgsService);
    emscAccessor = vi.spyOn(emscModule, 'getEmscService').mockReturnValue({
      searchEvents: mockEmscSearch,
      countEvents: mockEmscCount,
    } as unknown as emscModule.EmscService);
  });

  const invoke = {
    earthquakeSearchEvents: (input: unknown, ctx: Context) =>
      earthquakeSearchEvents.handler(earthquakeSearchEvents.input.parse(input), ctx as never),
    earthquakeCountEvents: (input: unknown, ctx: Context) =>
      earthquakeCountEvents.handler(earthquakeCountEvents.input.parse(input), ctx as never),
  };
  const spyFor = {
    earthquakeSearchEvents: { usgs: () => mockUsgsSearch, emsc: () => mockEmscSearch },
    earthquakeCountEvents: { usgs: () => mockUsgsCount, emsc: () => mockEmscCount },
  };

  describe.each(tools)(
    '$name — empty dates never reach a service (issue #29)',
    ({ name, tool }) => {
      it.each(['start_time', 'end_time'])(
        'fails validation on an empty %s before any service is resolved',
        (field) => {
          expect(() => tool.input.parse({ [field]: '' })).toThrow();
          expect(usgsAccessor).not.toHaveBeenCalled();
          expect(emscAccessor).not.toHaveBeenCalled();
          expect(spyFor[name].usgs()).not.toHaveBeenCalled();
          expect(spyFor[name].emsc()).not.toHaveBeenCalled();
        },
      );

      it('never lets an empty date appear in queryEcho, because it never parses', async () => {
        const ctx = createMockContext({ errors: tool.errors });
        await invoke[name]({ start_time: '2020-01-01' }, ctx as Context);
        const echo = getEnrichment(ctx).queryEcho as Record<string, unknown>;
        expect(echo.start_time).toBe('2020-01-01T00:00:00');
        expect(Object.values(echo)).not.toContain('');
      });
    },
  );

  describe.each(tools)(
    '$name — normalized dates reach both sources (issue #29)',
    ({ name, tool }) => {
      it.each([
        ['2020-3-5', '2020-03-05T00:00:00'],
        ['2020', '2020-01-01T00:00:00'],
      ])('sends %s upstream as %s on source=usgs', async (supplied, normalized) => {
        const ctx = createMockContext({ errors: tool.errors });
        await invoke[name]({ start_time: supplied }, ctx as Context);

        expect(spyFor[name].usgs().mock.calls[0]?.[0]).toMatchObject({ startTime: normalized });
        expect(
          (getEnrichment(ctx).queryEcho as { start_time?: string } | undefined)?.start_time,
        ).toBe(normalized);
      });

      it('sends the same normalized window to EMSC, ending the source divergence', async () => {
        const ctx = createMockContext({ errors: tool.errors });
        await invoke[name](
          { source: 'emsc', start_time: '2020', end_time: '2020-3-6' },
          ctx as Context,
        );

        expect(spyFor[name].emsc().mock.calls[0]?.[0]).toMatchObject({
          startTime: '2020-01-01T00:00:00',
          endTime: '2020-03-06T00:00:00',
        });
        expect(getEnrichment(ctx).queryEcho).toMatchObject({
          start_time: '2020-01-01T00:00:00',
          end_time: '2020-03-06T00:00:00',
        });
      });
    },
  );

  describe.each(tools)('$name — bounding box (issue #37)', ({ name, tool }) => {
    it('rejects a strictly inverted latitude pair with the declared reason', async () => {
      const ctx = createMockContext({ errors: tool.errors });
      await expect(
        invoke[name]({ min_latitude: 40, max_latitude: 30 }, ctx as Context),
      ).rejects.toMatchObject({ data: { reason: 'invalid_bounding_box' } });
      expect(spyFor[name].usgs()).not.toHaveBeenCalled();
    });

    it('rejects a strictly inverted longitude pair, including the antimeridian mistake', async () => {
      const ctx = createMockContext({ errors: tool.errors });
      await expect(
        invoke[name]({ min_longitude: 10, max_longitude: -10 }, ctx as Context),
      ).rejects.toMatchObject({ data: { reason: 'invalid_bounding_box' } });
    });

    it('carries an actionable recovery hint naming the extended-range escape', async () => {
      const ctx = createMockContext({ errors: tool.errors });
      const err = (await Promise.resolve(
        invoke[name]({ min_latitude: 40, max_latitude: 30 }, ctx as Context),
      ).catch((e: unknown) => e)) as { data: { recovery?: { hint?: string } } };
      expect(err.data.recovery?.hint).toBe(
        tool.errors?.find((e) => e.reason === 'invalid_bounding_box')?.recovery,
      );
      expect(err.data.recovery?.hint).toContain('antimeridian');
    });

    it('accepts an equal-value pair — a degenerate box both providers answer', async () => {
      const ctx = createMockContext({ errors: tool.errors });
      await invoke[name]({ min_latitude: 35, max_latitude: 35 }, ctx as Context);
      expect(spyFor[name].usgs().mock.calls[0]?.[0]).toMatchObject({
        minLatitude: 35,
        maxLatitude: 35,
      });
      expect(getEnrichment(ctx).queryEcho).toMatchObject({
        min_latitude: 35,
        max_latitude: 35,
      });
    });

    it('accepts an equal-value longitude pair too', async () => {
      const ctx = createMockContext({ errors: tool.errors });
      await invoke[name]({ min_longitude: -120, max_longitude: -120 }, ctx as Context);
      expect(spyFor[name].usgs().mock.calls[0]?.[0]).toMatchObject({
        minLongitude: -120,
        maxLongitude: -120,
      });
    });

    it('forwards a 0 edge end to end — the equator survives the truthy trap', async () => {
      const ctx = createMockContext({ errors: tool.errors });
      await invoke[name]({ min_latitude: 0, min_longitude: 0, max_longitude: 0 }, ctx as Context);
      expect(spyFor[name].usgs().mock.calls[0]?.[0]).toMatchObject({
        minLatitude: 0,
        minLongitude: 0,
        maxLongitude: 0,
      });
      expect(getEnrichment(ctx).queryEcho).toMatchObject({
        min_latitude: 0,
        min_longitude: 0,
        max_longitude: 0,
      });
    });

    it('combines the box with the circle group instead of rejecting it', async () => {
      const ctx = createMockContext({ errors: tool.errors });
      await invoke[name](
        {
          latitude: 35,
          longitude: -120,
          radius_km: 500,
          min_latitude: 30,
          max_latitude: 40,
        },
        ctx as Context,
      );
      expect(spyFor[name].usgs().mock.calls[0]?.[0]).toMatchObject({
        radiusKm: 500,
        minLatitude: 30,
        maxLatitude: 40,
      });
    });

    it('still enforces the circle triple all-or-nothing rule alongside a box', async () => {
      const ctx = createMockContext({ errors: tool.errors });
      await expect(
        invoke[name]({ latitude: 35, min_latitude: 30, max_latitude: 40 }, ctx as Context),
      ).rejects.toMatchObject({ data: { reason: 'invalid_radius' } });
    });

    it('forwards the box unchanged to EMSC — not a USGS-only filter', async () => {
      const ctx = createMockContext({ errors: tool.errors });
      await invoke[name]({ source: 'emsc', min_latitude: 35, max_latitude: 42 }, ctx as Context);
      expect(spyFor[name].emsc().mock.calls[0]?.[0]).toMatchObject({
        minLatitude: 35,
        maxLatitude: 42,
      });
      expect(getEnrichment(ctx).ignoredFilters).toBeUndefined();
      expect(getEnrichment(ctx).queryEcho).toMatchObject({ min_latitude: 35, max_latitude: 42 });
    });

    it('omits every box key from queryEcho when no edge was supplied', async () => {
      const ctx = createMockContext({ errors: tool.errors });
      await invoke[name]({ min_magnitude: 5 }, ctx as Context);
      const echo = getEnrichment(ctx).queryEcho as Record<string, unknown>;
      for (const key of ['min_latitude', 'max_latitude', 'min_longitude', 'max_longitude']) {
        expect(echo).not.toHaveProperty(key);
      }
    });
  });

  describe.each(tools)('$name — alert_level stays a minimum end to end (#31)', ({ name, tool }) => {
    it('echoes the caller value unchanged while the adapter renames the parameter', async () => {
      const ctx = createMockContext({ errors: tool.errors });
      await invoke[name]({ alert_level: 'green' }, ctx as Context);
      expect(spyFor[name].usgs().mock.calls[0]?.[0]).toMatchObject({ alertLevel: 'green' });
      expect(getEnrichment(ctx).queryEcho).toMatchObject({ alert_level: 'green' });
    });
  });

  // --- queryEcho ⟺ upstream querystring ------------------------------------------------

  /** queryEcho key → the FDSN parameter each adapter builds from it. */
  const USGS_PARAM_OF: Record<string, string> = {
    start_time: 'starttime',
    end_time: 'endtime',
    updated_after: 'updatedafter',
    min_magnitude: 'minmagnitude',
    max_magnitude: 'maxmagnitude',
    latitude: 'latitude',
    longitude: 'longitude',
    radius_km: 'maxradiuskm',
    min_latitude: 'minlatitude',
    max_latitude: 'maxlatitude',
    min_longitude: 'minlongitude',
    max_longitude: 'maxlongitude',
    min_depth_km: 'mindepth',
    max_depth_km: 'maxdepth',
    alert_level: 'minalertlevel',
    min_felt: 'minfelt',
    min_significance: 'minsig',
    min_mmi: 'minmmi',
    min_cdi: 'mincdi',
    event_type: 'eventtype',
    limit: 'limit',
    offset: 'offset',
    order_by: 'orderby',
  };
  const EMSC_PARAM_OF: Record<string, string> = { ...USGS_PARAM_OF, radius_km: 'maxradius' };

  /** Every filter this batch owns, supplied at once. */
  const fullFilterInput = {
    start_time: '2020-3-5',
    end_time: '2020-03-06',
    updated_after: '2026-02-30',
    min_magnitude: 2.5,
    max_magnitude: 8,
    latitude: 35,
    longitude: -120,
    radius_km: 500,
    min_latitude: 0,
    max_latitude: 40,
    min_longitude: 0,
    max_longitude: 20,
    min_depth_km: 0,
    max_depth_km: 700,
    alert_level: 'green',
    min_felt: 10,
    min_significance: 600,
    min_mmi: 6.5,
    min_cdi: 5,
    event_type: 'earthquake',
  };

  /** Run the real adapter over the params the handler produced and return its querystring. */
  async function querystringFor(
    source: 'usgs' | 'emsc',
    params: EarthquakeQueryParams,
  ): Promise<URLSearchParams> {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ type: 'FeatureCollection', features: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const service =
      source === 'usgs'
        ? new UsgsService({} as AppConfig, {} as StorageService, 'https://usgs.test', 5000)
        : new EmscService({} as AppConfig, {} as StorageService, 'https://emsc.test', 5000);
    await service.searchEvents(params, createMockContext() as Context);
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    vi.unstubAllGlobals();
    return url.searchParams;
  }

  describe.each(tools)(
    '$name — queryEcho reports only what was sent (#29, #32, #37)',
    ({ name, tool }) => {
      it.each(['usgs', 'emsc'] as const)(
        'every queryEcho entry maps to a %s parameter that is actually in the request',
        async (source) => {
          const ctx = createMockContext({ errors: tool.errors });
          await invoke[name]({ ...fullFilterInput, source }, ctx as Context);

          const params = spyFor[name][source]().mock.calls[0]?.[0] as EarthquakeQueryParams;
          const sent = await querystringFor(source, params);
          const echo = getEnrichment(ctx).queryEcho as Record<string, unknown>;
          const paramOf = source === 'usgs' ? USGS_PARAM_OF : EMSC_PARAM_OF;
          expect(echo.updated_after).toBe('2026-03-02T00:00:00');

          // Forward direction: nothing is echoed that was not sent.
          for (const [key, value] of Object.entries(echo)) {
            if (key === 'source') continue;
            const param = paramOf[key];
            expect(param, `queryEcho.${key} has no known FDSN parameter`).toBeDefined();
            expect(sent.has(param as string), `${key} echoed but ${param} not sent`).toBe(true);
            if (key !== 'radius_km') expect(sent.get(param as string)).toBe(String(value));
          }

          // Reverse direction: nothing filter-shaped is sent that was not echoed.
          const echoedParams = new Set(
            Object.keys(echo)
              .filter((key) => key !== 'source')
              .map((key) => paramOf[key]),
          );
          for (const param of sent.keys()) {
            if (param === 'format') continue;
            expect(echoedParams.has(param), `${param} sent but not echoed`).toBe(true);
          }
        },
      );

      it('drops the USGS-only filters from both the echo and the EMSC request', async () => {
        const ctx = createMockContext({ errors: tool.errors });
        await invoke[name]({ ...fullFilterInput, source: 'emsc' }, ctx as Context);

        const params = spyFor[name].emsc().mock.calls[0]?.[0] as EarthquakeQueryParams;
        const sent = await querystringFor('emsc', params);
        const echo = getEnrichment(ctx).queryEcho as Record<string, unknown>;

        for (const key of [
          'alert_level',
          'min_felt',
          'min_significance',
          'min_mmi',
          'min_cdi',
          'event_type',
        ]) {
          expect(echo).not.toHaveProperty(key);
        }
        // EMSC answers minmmi and mincdi with HTTP 400 "Unknown request parameters(s)".
        for (const param of [
          'minalertlevel',
          'alertlevel',
          'minfelt',
          'minsig',
          'minmmi',
          'mincdi',
          'eventtype',
        ]) {
          expect(sent.has(param)).toBe(false);
        }
        expect(getEnrichment(ctx).ignoredFilters).toEqual([
          'alert_level',
          'event_type',
          'min_cdi',
          'min_felt',
          'min_mmi',
          'min_significance',
        ]);
      });

      it('sends min_mmi and min_cdi to USGS only when supplied (issue #65)', async () => {
        const ctx = createMockContext({ errors: tool.errors });
        await invoke[name]({ min_mmi: 7, min_cdi: 6.5 }, ctx as Context);
        let params = spyFor[name].usgs().mock.calls[0]?.[0] as EarthquakeQueryParams;
        let sent = await querystringFor('usgs', params);
        expect(sent.get('minmmi')).toBe('7');
        expect(sent.get('mincdi')).toBe('6.5');
        expect(getEnrichment(ctx).queryEcho).toMatchObject({ min_mmi: 7, min_cdi: 6.5 });

        const bareCtx = createMockContext({ errors: tool.errors });
        await invoke[name]({ min_magnitude: 5 }, bareCtx as Context);
        params = spyFor[name].usgs().mock.calls[1]?.[0] as EarthquakeQueryParams;
        sent = await querystringFor('usgs', params);
        expect(sent.has('minmmi')).toBe(false);
        expect(sent.has('mincdi')).toBe(false);
        expect(getEnrichment(bareCtx).queryEcho).not.toHaveProperty('min_mmi');
        expect(getEnrichment(bareCtx).queryEcho).not.toHaveProperty('min_cdi');
      });

      it.each([
        [0, '>=1'],
        [12.5, '<=12'],
      ])(
        'rejects min_mmi=%s on both surfaces before any service is resolved (issue #65)',
        async (value, bound) => {
          const result = await runToolContract(tool, { min_mmi: value, min_cdi: value });
          expect(result.isError).toBe(true);
          expect(result.structuredContent).toMatchObject({
            error: { code: JsonRpcErrorCode.InvalidParams },
          });
          const text = JSON.stringify(result.content);
          expect(text).toContain(`min_mmi: Too ${value < 1 ? 'small' : 'big'}`);
          expect(text).toContain(`min_cdi: Too ${value < 1 ? 'small' : 'big'}`);
          expect(text).toContain(bound);
          expect(usgsAccessor).not.toHaveBeenCalled();
          expect(spyFor[name].usgs()).not.toHaveBeenCalled();
        },
      );
    },
  );

  // --- content[] surface ----------------------------------------------------------------

  it('omits undefined query fields and preserves zero', () => {
    expect(renderQueryEcho({ latitude: 0, min_felt: undefined, offset: 1 })).toBe(
      '**Query echo:** latitude=0 · offset=1',
    );
  });

  it('leaves times and coordinates unescaped', () => {
    expect(renderQueryEcho({ start_time: '2026-06-24T12:34:56.000Z', latitude: 1.25 })).toBe(
      '**Query echo:** start_time=2026-06-24T12:34:56.000Z · latitude=1.25',
    );
  });

  describe.each(tools)('$name — query echo text', ({ tool }) => {
    function parseTrailer(result: Awaited<ReturnType<typeof runToolContract>>, gfm = false) {
      const trailer = result.content?.at(-1);
      if (trailer?.type !== 'text') throw new Error('Missing query trailer');
      return marked.parse(trailer.text, { async: false, gfm });
    }

    it.each([
      '[a](https://example.org)',
      'visit http://example.org',
      'visit www.example.org',
      'user@example.org',
      'FTP://example.org',
    ])('keeps %s literal in both the echo and notice', async (value) => {
      const event_type = `earthquake,${value}`;
      const result = await runToolContract(tool, { event_type });
      expect(result.structuredContent).toMatchObject({
        queryEcho: { event_type },
        notice: expect.stringContaining(value),
      });
      for (const gfm of [false, true]) {
        const parsed = parseTrailer(result, gfm);
        expect(parsed).not.toContain('<a ');
        expect(parsed).toContain(`event_type=${event_type} · source=usgs`);
        expect(parsed).toContain(`&quot;${value}&quot; is not a listed USGS event type`);
      }
    });

    it.each([
      ['*unknown*', 'earthquake,*unknown*'],
      ['<unknown>', 'earthquake,&lt;unknown&gt;'],
      ['[a](https://example.org)', 'earthquake,[a](https://example.org)'],
      ['a\n\n# b', 'earthquake,a<br><br># b'],
      ['a\rb', '&quot;earthquake,a\\rb&quot;'],
      ['a\r\nb', '&quot;earthquake,a\\r\\nb&quot;'],
      ['a\0b', '&quot;earthquake,a\\u0000b&quot;'],
    ])('keeps %j literal in a normalized list and preserves the notice', async (value, html) => {
      const result = await runToolContract(tool, { event_type: `earthquake, ${value}` });
      expect(result.structuredContent).toMatchObject({
        queryEcho: { event_type: `earthquake,${value}` },
        notice: expect.stringContaining('is not a listed USGS event type'),
      });
      const parsed = parseTrailer(result);
      expect(parsed).toContain(`event_type=${html} · source=usgs`);
      expect(parsed).toContain('<blockquote>');
      expect(parsed).not.toMatch(/<(?:em|unknown|h1|a)\b/);
    });

    it.each(['usgs', 'emsc'] as const)('escapes applied %s type filters', async (source) => {
      const result = await runToolContract(tool, {
        source,
        magnitude_type: '*mb*',
        product_type: '<pager>',
      });
      expect(result.structuredContent).toMatchObject({ queryEcho: { magnitude_type: '*mb*' } });
      const parsed = parseTrailer(result);
      expect(parsed).toContain('magnitude_type=*mb*');
      if (source === 'usgs') {
        expect(result.structuredContent).toMatchObject({ queryEcho: { product_type: '<pager>' } });
        expect(parsed).toContain('product_type=&lt;pager&gt;');
      } else {
        expect(result.structuredContent).toMatchObject({ ignoredFilters: ['product_type'] });
        expect(parsed).not.toContain('product_type=');
      }
    });

    it('renders the normalized filters and omits USGS-only values on EMSC', async () => {
      const result = await runToolContract(tool, {
        source: 'emsc',
        magnitude_type: ' mb ',
        product_type: 'moment-tensor',
        event_type: 'earthquake',
      });
      expect(result.structuredContent).toMatchObject({
        queryEcho: { magnitude_type: 'mb', source: 'emsc' },
        ignoredFilters: ['event_type', 'product_type'],
      });
      const text = JSON.stringify(result.content);
      expect(text).toContain('magnitude_type=mb · source=emsc');
      expect(text).not.toContain('event_type=');
      expect(text).not.toContain('product_type=');
    });
  });

  describe.each(tools)(
    '$name — the box reaches content[], not just structuredContent',
    ({ name, tool }) => {
      it('renders every box edge in the queryEcho trailer', async () => {
        const ctx = createMockContext({ errors: tool.errors });
        await invoke[name](
          { min_latitude: 0, max_latitude: 40, min_longitude: 170, max_longitude: 190 },
          ctx as Context,
        );

        const echo = getEnrichment(ctx).queryEcho as Record<string, unknown>;
        const rendered = tool.enrichmentTrailer?.queryEcho?.render?.(echo as never);
        const text = typeof rendered === 'string' ? rendered : String(rendered);
        expect(text).toContain('min_latitude=0');
        expect(text).toContain('max_latitude=40');
        expect(text).toContain('min_longitude=170');
        expect(text).toContain('max_longitude=190');
      });
    },
  );

  it('search still renders its events for a box-only query, and says so when empty', async () => {
    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const result = await invoke.earthquakeSearchEvents(
      { min_latitude: 30, max_latitude: 40 },
      ctx as Context,
    );
    expect((earthquakeSearchEvents.format!(result)[0] as { text: string }).text).toContain(
      'us1234567',
    );

    mockUsgsSearch.mockResolvedValue({ events: [], count: 0 });
    const emptyCtx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const empty = await invoke.earthquakeSearchEvents(
      { min_latitude: 30, max_latitude: 40 },
      emptyCtx as Context,
    );
    expect(empty.count).toBe(0);
    expect((earthquakeSearchEvents.format!(empty)[0] as { text: string }).text).toContain(
      'No events on this page.',
    );
    expect(getEnrichment(emptyCtx).notice).toContain('broadening');
  });

  it('count renders its box-scoped total on the content[] surface', async () => {
    const ctx = createMockContext({ errors: earthquakeCountEvents.errors });
    const result = await invoke.earthquakeCountEvents(
      { min_latitude: 30, max_latitude: 40 },
      ctx as Context,
    );
    const text = (earthquakeCountEvents.format!(result)[0] as { text: string }).text;
    expect(text).toContain('12');
    expect(text).toContain('USGS');
  });
});

// --- Unlisted type values behind a zero result (issue #66) ------------------------------

/** The vocabulary USGS published at /fdsnws/event/1/application.json, trimmed. */
const vocabulary = JSON.parse(fixture('application.json')) as UsgsVocabulary;
const CLOSING = 'USGS matches an unlisted value against no events.';

describe('unlistedValueSentences — the vocabulary check both tools share (issue #66)', () => {
  it.each([
    ['a listed event type', { eventType: 'earthquake' }],
    ['a listed type in another case', { eventType: 'Quarry Blast' }],
    ['the underscore spelling USGS also lists', { eventType: 'quarry_blast' }],
    ['a comma list of listed types', { eventType: 'earthquake,explosion' }],
    ['a trailing empty comma segment beside a listed type', { eventType: 'earthquake,' }],
    ['a leading empty comma segment beside a listed type', { eventType: ',earthquake' }],
    ['a middle empty comma segment beside listed types', { eventType: 'earthquake,,explosion' }],
    ['a listed magnitude type in another case', { magnitudeType: 'MWW' }],
    ['a listed product type in another case', { productType: 'Moment-Tensor' }],
    ['no checked filter', { minMagnitude: 6 }],
  ] satisfies [string, EarthquakeQueryParams][])('names nothing for %s', (_label, params) => {
    expect(unlistedValueSentences(params, vocabulary)).toBeUndefined();
  });

  it.each([
    [
      'the detail-group spelling of a product type',
      { productType: 'moment_tensor' },
      `product_type "moment_tensor" is not a listed USGS product type; did you mean "moment-tensor"? ${CLOSING}`,
    ],
    [
      'a type with no close match',
      { eventType: 'quake' },
      `event_type "quake" is not a listed USGS event type. ${CLOSING}`,
    ],
    [
      'only the unlisted member of a comma list',
      { eventType: 'earthquake,quake' },
      `event_type "quake" is not a listed USGS event type. ${CLOSING}`,
    ],
    [
      'only the unlisted member when empty comma segments are also present',
      { eventType: 'earthquake,,explosin,' },
      `event_type "explosin" is not a listed USGS event type. ${CLOSING}`,
    ],
    [
      'an all-empty comma list as an unlisted empty value',
      { eventType: ',' },
      `event_type "" is not a listed USGS event type. ${CLOSING}`,
    ],
    [
      'a padded member, which USGS does not trim',
      { eventType: 'earthquake, explosion' },
      `event_type " explosion" is not a listed USGS event type; did you mean "explosion"? ${CLOSING}`,
    ],
    [
      'a repeated member once',
      { eventType: 'quake,quake' },
      `event_type "quake" is not a listed USGS event type. ${CLOSING}`,
    ],
    [
      'every close match, joined with or',
      { eventType: 'Sonic-Boom' },
      `event_type "Sonic-Boom" is not a listed USGS event type; did you mean "sonic boom" or "sonicboom" or "sonic_boom"? ${CLOSING}`,
    ],
    [
      'a close match differing in case and spacing',
      { eventType: 'rock-slide' },
      `event_type "rock-slide" is not a listed USGS event type; did you mean "Rock Slide" or "rockslide"? ${CLOSING}`,
    ],
    [
      'a magnitude list, which USGS reads as one value',
      { magnitudeType: 'mb,mww' },
      `magnitude_type "mb,mww" is not a listed USGS magnitude type. ${CLOSING}`,
    ],
    [
      'quotes and backslashes in a value as a JSON string',
      { productType: 'a"b\\c' },
      `product_type "a\\"b\\\\c" is not a listed USGS product type. ${CLOSING}`,
    ],
    [
      'all three fields in input order, closing once',
      { productType: 'finite_fault', magnitudeType: 'm_ww', eventType: 'quake' },
      `event_type "quake" is not a listed USGS event type. magnitude_type "m_ww" is not a listed USGS magnitude type; did you mean "mww"? product_type "finite_fault" is not a listed USGS product type; did you mean "finite-fault"? ${CLOSING}`,
    ],
  ] satisfies [string, EarthquakeQueryParams, string][])('names %s', (_label, params, expected) => {
    expect(unlistedValueSentences(params, vocabulary)).toBe(expected);
  });

  it('runs no lookup for a query that sent none of the checked filters', async () => {
    const getVocabulary = vi.fn();
    const accessor = vi
      .spyOn(usgsModule, 'getUsgsService')
      .mockReturnValue({ getVocabulary } as unknown as usgsModule.UsgsService);
    expect(
      await unlistedValueNotice({ minMagnitude: 6 }, createMockContext(), Date.now() + 50_000),
    ).toBeUndefined();
    expect(accessor).not.toHaveBeenCalled();
    expect(getVocabulary).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it.each([undefined, 'earthquake', 'quake', ',', ',,'])(
    'unlistedEventTypeListNotice skips lookup for %j without non-empty comma members (issue #80)',
    async (eventType) => {
      const getVocabulary = vi.fn();
      const accessor = vi
        .spyOn(usgsModule, 'getUsgsService')
        .mockReturnValue({ getVocabulary } as unknown as usgsModule.UsgsService);
      expect(
        await unlistedEventTypeListNotice(eventType, createMockContext(), Date.now() + 50_000),
      ).toBeUndefined();
      expect(accessor).not.toHaveBeenCalled();
      expect(getVocabulary).not.toHaveBeenCalled();
      vi.restoreAllMocks();
    },
  );
});

describe('emscMagnitudeCaseNotice', () => {
  it.each([undefined, 'mw', 'mb', 'ml', '123'])('leaves %s without a suggestion', (type) => {
    expect(emscMagnitudeCaseNotice(type)).toBeUndefined();
  });

  it.each(['mww', 'Mww', 'MWW'])(
    'points %s to "mw" because EMSC has no mww (issue #78)',
    (type) => {
      expect(emscMagnitudeCaseNotice(type)).toBe(
        'EMSC has no "mww" magnitude_type and matches types case-sensitively. Try "mw" for moment magnitude.',
      );
    },
  );

  it.each([
    ['Mw', '"mw"'],
    ['MW', '"mw"'],
    ['ML', '"ml"'],
    ['MD', '"md"'],
    ['A"\nB', '"a\\"\\nb"'],
  ])('suggests the lowercase spelling of %s', (type, spelling) => {
    expect(emscMagnitudeCaseNotice(type)).toBe(
      `EMSC matches magnitude_type case-sensitively. Try ${spelling} if you meant the lowercase type.`,
    );
  });

  it('describes EMSC missing mww and nonzero comma-list event_type checks on shared filter fields', () => {
    const magDesc = earthquakeFilterFields.magnitude_type.description ?? '';
    expect(magDesc).toContain('case-sensitively');
    expect(magDesc).toContain('"ML"');
    expect(magDesc).toContain('"MD"');
    expect(magDesc).toContain('has no "mww"');
    expect(magDesc).toContain('"mw"');

    const eventDesc = earthquakeFilterFields.event_type.description ?? '';
    expect(eventDesc).toContain('comma-separated');
    expect(eventDesc).toContain('nonzero');
  });
});

describe('renderNotice — caller text in a notice stays text on content[] (issue #66)', () => {
  it.each([
    'event_type "*quake* `x`" is not a listed USGS event type.',
    'product_type "[a](x.test) <b> &amp; |c| ~d~" is not listed.',
    'magnitude_type "_m_ \\w __x" and "a b\u000bc" are not listed.',
  ])('reads back as the escaped whole line would: %s', (notice) => {
    expect(renderNotice(notice)).toBe(`> ${escapeMarkdownInline(notice)}`);
  });

  it('escapes a URL alongside other Markdown punctuation', () => {
    expect(
      renderNotice('product_type "[a](https://x.test) <b> &amp; |c| ~d~" is not listed.'),
    ).toBe(
      '> product_type "\\[a\\](https\\://x.test) \\<b> \\&amp; \\|c\\| \\~d\\~" is not listed.',
    );
  });

  it('escapes Markdown punctuation and leaves server text untouched', () => {
    expect(renderNotice('event_type "*quake*" is not a listed USGS event type.')).toBe(
      '> event_type "\\*quake\\*" is not a listed USGS event type.',
    );
    expect(renderNotice('Requested limit 5000; applied limit 1000, the per-call cap.')).toBe(
      '> Requested limit 5000; applied limit 1000, the per-call cap.',
    );
  });

  it('keeps a hyphen inside the line as ordinary text', () => {
    expect(renderNotice('event_type "a - b" is not listed.')).toBe(
      '> event_type "a - b" is not listed.',
    );
  });
});

describe('the unlisted-value notice stays linear in caller text (issue #66)', () => {
  const sizes = [5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 320_000];
  const shapes: [string, (size: number) => string][] = [
    ['one long line ending in a break', (size) => `${'§1 x'.repeat(size / 4)}\ny`],
    ['breaks throughout', (size) => '  \r\n'.repeat(size / 4)],
    ['one whitespace run inside the value', (size) => `a${' '.repeat(size)}b`],
    ['commas throughout', (size) => ','.repeat(size)],
    ['separators to fold', (size) => '-_ '.repeat(size / 3)],
  ];

  /**
   * The path a caller value takes: split and fold into sentences, then the content[] render.
   * event_type alone, the one field split on commas; the other two share every later step.
   */
  const notice = (value: string) =>
    renderNotice(
      `No events matched the query. ${unlistedValueSentences({ eventType: value }, vocabulary)}`,
    );

  /** Thread CPU µs per call: the least of several runs, each a batch so small inputs register. */
  const cpuMicros = (value: string, batch: number) => {
    let least = Number.POSITIVE_INFINITY;
    for (let run = 0; run < 3; run++) {
      const before = process.threadCpuUsage();
      for (let call = 0; call < batch; call++) notice(value);
      const spent = process.threadCpuUsage(before);
      least = Math.min(least, (spent.user + spent.system) / batch);
    }
    return least;
  };

  it.each(shapes)('stays linear on %s', (_label, make) => {
    // Unmeasured warm-up, so the smallest size — the ratio's denominator — is not timed cold.
    cpuMicros(make(sizes[0] ?? 0), 4);
    const times: number[] = [];
    for (const size of sizes) {
      times.push(cpuMicros(make(size), Math.max(1, 20_000 / size)));
      // An absolute bound at each size before growing the input further.
      expect(times.at(-1)).toBeLessThan(1_000_000);
    }
    const ratio = (times.at(-1) ?? 0) / Math.max(times[0] ?? 1, 1);
    expect(ratio).toBeLessThan(256);
  });
});

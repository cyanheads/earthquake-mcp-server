/**
 * @fileoverview Tests for the earthquake-search-events tool.
 * @module tests/tools/earthquake-search-events.tool.test
 */

import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { earthquakeSearchEvents } from '@/mcp-server/tools/definitions/earthquake-search-events.tool.js';
import type { EarthquakeEventOutput } from '@/mcp-server/tools/schemas.js';
import * as emscModule from '@/services/emsc/emsc-service.js';
import { CALL_DEADLINE_MS } from '@/services/upstream-call.js';
import * as usgsModule from '@/services/usgs/usgs-service.js';
import { fixture, hang } from '../helpers/usgs-fetch-stub.js';

const sampleEvent: EarthquakeEventOutput = {
  id: 'us6000sznj',
  title: 'M 5.8 - 50 km W of Tokyo, Japan',
  magnitude: 5.8,
  magnitude_type: 'mww',
  time: '2026-05-01T08:00:00.000Z',
  updated: '2026-05-01T08:30:00.000Z',
  place: '50 km W of Tokyo, Japan',
  latitude: 35.6762,
  longitude: 139.6503,
  depth_km: 35,
  felt: 50,
  cdi: 4.1,
  mmi: 4.8,
  alert: 'green',
  tsunami: 0,
  significance: 540,
  status: 'reviewed',
  event_url: 'https://earthquake.usgs.gov/earthquakes/eventpage/us6000sznj',
};

const emscEvent: EarthquakeEventOutput = {
  id: 'emsc-2026-xyz',
  title: 'M 4.2 - TURKEY',
  magnitude: 4.2,
  magnitude_type: 'ml',
  time: '2026-05-01T06:00:00.000Z',
  updated: '2026-05-01T06:10:00.000Z',
  place: 'TURKEY',
  latitude: 39.0,
  longitude: 35.0,
  depth_km: 12,
  felt: null,
  cdi: null,
  mmi: null,
  alert: null,
  tsunami: 0,
  significance: null,
  status: 'reviewed',
};

describe('earthquakeSearchEvents', () => {
  let mockUsgsSearch: ReturnType<typeof vi.fn>;
  let mockEmscSearch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockUsgsSearch = vi.fn();
    mockEmscSearch = vi.fn();
    vi.spyOn(usgsModule, 'getUsgsService').mockReturnValue({
      searchEvents: mockUsgsSearch,
    } as unknown as usgsModule.UsgsService);
    vi.spyOn(emscModule, 'getEmscService').mockReturnValue({
      searchEvents: mockEmscSearch,
    } as unknown as emscModule.EmscService);
  });

  it('searches USGS by default', async () => {
    mockUsgsSearch.mockResolvedValue({ events: [sampleEvent], count: 1 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ min_magnitude: 5.0 });
    const result = await earthquakeSearchEvents.handler(input, ctx);

    expect(result.source).toBe('usgs');
    expect(result.count).toBe(1);
    expect(result.events[0]?.id).toBe('us6000sznj');
    expect(mockUsgsSearch).toHaveBeenCalledOnce();
    expect(mockEmscSearch).not.toHaveBeenCalled();
  });

  it('routes to EMSC when source=emsc', async () => {
    mockEmscSearch.mockResolvedValue({ events: [emscEvent], count: 1 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ source: 'emsc', min_magnitude: 3.0 });
    const result = await earthquakeSearchEvents.handler(input, ctx);

    expect(result.source).toBe('emsc');
    expect(result.events[0]?.id).toBe('emsc-2026-xyz');
    expect(mockEmscSearch).toHaveBeenCalledOnce();
    expect(mockUsgsSearch).not.toHaveBeenCalled();
  });

  it('throws invalid_radius when lat/lon provided without radius_km', async () => {
    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ latitude: 35.0, longitude: 139.0 });

    await expect(earthquakeSearchEvents.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'invalid_radius' },
    });
  });

  it('throws invalid_radius when radius_km provided without lat/lon', async () => {
    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ radius_km: 100 });

    await expect(earthquakeSearchEvents.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'invalid_radius' },
    });
  });

  it('accepts complete radius search params', async () => {
    mockUsgsSearch.mockResolvedValue({ events: [], count: 0 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({
      latitude: 35.0,
      longitude: 139.0,
      radius_km: 100,
    });
    const result = await earthquakeSearchEvents.handler(input, ctx);
    expect(result.count).toBe(0);
  });

  it('populates totalCount enrichment when service returns it', async () => {
    mockUsgsSearch.mockResolvedValue({
      events: [sampleEvent],
      count: 1,
      totalCount: 500,
    });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ min_magnitude: 5.0 });
    await earthquakeSearchEvents.handler(input, ctx);

    expect(getEnrichment(ctx).totalCount).toBe(500);
  });

  it('omits totalCount enrichment when service does not return it', async () => {
    mockUsgsSearch.mockResolvedValue({ events: [], count: 0 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({});
    await earthquakeSearchEvents.handler(input, ctx);

    expect(getEnrichment(ctx).totalCount).toBeUndefined();
  });

  it('sets truncated enrichment when count equals limit', async () => {
    const events = Array.from({ length: 100 }, (_, i) => ({ ...sampleEvent, id: `us${i}` }));
    mockUsgsSearch.mockResolvedValue({ events, count: 100 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ limit: 100 });
    await earthquakeSearchEvents.handler(input, ctx);

    expect(getEnrichment(ctx).truncated).toBe(true);
  });

  it('does not set truncated enrichment when count is below limit', async () => {
    mockUsgsSearch.mockResolvedValue({ events: [sampleEvent], count: 1 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ limit: 100 });
    await earthquakeSearchEvents.handler(input, ctx);

    expect(getEnrichment(ctx).truncated).toBeUndefined();
  });

  it('populates notice enrichment on empty results', async () => {
    mockUsgsSearch.mockResolvedValue({ events: [], count: 0 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ min_magnitude: 8.0 });
    await earthquakeSearchEvents.handler(input, ctx);

    const notice = getEnrichment(ctx).notice as string | undefined;
    expect(notice).toBeDefined();
    expect(notice).toContain('No events');
  });

  it('falls back to the generic capped notice when the service reports neither a total nor a count failure', async () => {
    const events = Array.from({ length: 5 }, (_, i) => ({ ...sampleEvent, id: `us${i}` }));
    mockUsgsSearch.mockResolvedValue({ events, count: 5 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ limit: 5 });
    await earthquakeSearchEvents.handler(input, ctx);

    const notice = getEnrichment(ctx).notice as string | undefined;
    expect(notice).toBeDefined();
    expect(notice).toContain('earthquake_count_events');
    // A count failure has its own notice and its own flag (issue #36).
    expect(notice).not.toContain('failed');
    expect(getEnrichment(ctx).countUnavailable).toBeUndefined();
  });

  it('truncation notice carries the total match count when the service returns it', async () => {
    const events = Array.from({ length: 5 }, (_, i) => ({ ...sampleEvent, id: `us${i}` }));
    mockUsgsSearch.mockResolvedValue({ events, count: 5, totalCount: 4821 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ limit: 5 });
    await earthquakeSearchEvents.handler(input, ctx);

    const notice = getEnrichment(ctx).notice as string | undefined;
    expect(notice).toContain('4821');
    expect(notice).not.toContain('earthquake_count_events');
  });

  it('does not populate notice on normal non-empty result', async () => {
    mockUsgsSearch.mockResolvedValue({ events: [sampleEvent], count: 1 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ min_magnitude: 5.0 });
    await earthquakeSearchEvents.handler(input, ctx);

    expect(getEnrichment(ctx).notice).toBeUndefined();
  });

  it('propagates service errors', async () => {
    mockUsgsSearch.mockRejectedValue(new Error('USGS down'));

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ min_magnitude: 5.0 });

    await expect(earthquakeSearchEvents.handler(input, ctx)).rejects.toThrow('USGS down');
  });

  it('formats results with source and count', () => {
    const output = {
      count: 1,
      source: 'usgs' as const,
      events: [sampleEvent],
    };
    const blocks = earthquakeSearchEvents.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('USGS');
    expect(text).toContain('us6000sznj');
    expect(text).toContain('5.8');
    expect(text).toContain('Tokyo');
  });

  it('formats empty results with no-events message', () => {
    const output = { count: 0, source: 'usgs' as const, events: [] };
    const blocks = earthquakeSearchEvents.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('No events');
  });
});

describe('earthquakeSearchEvents — 30-day default time window (issue #12)', () => {
  let mockUsgsSearch: ReturnType<typeof vi.fn>;
  let mockEmscSearch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockUsgsSearch = vi.fn().mockResolvedValue({ events: [], count: 0 });
    mockEmscSearch = vi.fn().mockResolvedValue({ events: [], count: 0 });
    vi.spyOn(usgsModule, 'getUsgsService').mockReturnValue({
      searchEvents: mockUsgsSearch,
    } as unknown as usgsModule.UsgsService);
    vi.spyOn(emscModule, 'getEmscService').mockReturnValue({
      searchEvents: mockEmscSearch,
    } as unknown as emscModule.EmscService);
  });

  it('sends an explicit startTime of end_time − 30 days when start_time is omitted', async () => {
    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ end_time: '2026-06-30' });
    await earthquakeSearchEvents.handler(input, ctx);

    const expected = new Date(new Date('2026-06-30').getTime() - 30 * 86_400_000).toISOString();
    expect(mockUsgsSearch).toHaveBeenCalledWith(
      expect.objectContaining({ startTime: expected, endTime: '2026-06-30T00:00:00' }),
      ctx,
    );
  });

  it('sends the same explicit startTime to EMSC — no upstream default divergence', async () => {
    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ source: 'emsc', end_time: '2026-06-30' });
    await earthquakeSearchEvents.handler(input, ctx);

    const expected = new Date(new Date('2026-06-30').getTime() - 30 * 86_400_000).toISOString();
    expect(mockEmscSearch).toHaveBeenCalledWith(
      expect.objectContaining({ startTime: expected }),
      ctx,
    );
  });

  it('resolves an explicit date-only start_time to midnight', async () => {
    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ start_time: '2026-05-31' });
    await earthquakeSearchEvents.handler(input, ctx);

    expect(mockUsgsSearch).toHaveBeenCalledWith(
      expect.objectContaining({ startTime: '2026-05-31T00:00:00' }),
      ctx,
    );
  });
});

describe('earthquakeSearchEvents — queryEcho enrichment (issue #11)', () => {
  let mockUsgsSearch: ReturnType<typeof vi.fn>;
  let mockEmscSearch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockUsgsSearch = vi.fn();
    mockEmscSearch = vi.fn();
    vi.spyOn(usgsModule, 'getUsgsService').mockReturnValue({
      searchEvents: mockUsgsSearch,
    } as unknown as usgsModule.UsgsService);
    vi.spyOn(emscModule, 'getEmscService').mockReturnValue({
      searchEvents: mockEmscSearch,
    } as unknown as emscModule.EmscService);
  });

  it('populates queryEcho with effective params including the resolved start_time', async () => {
    mockUsgsSearch.mockResolvedValue({ events: [sampleEvent], count: 1 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ end_time: '2026-06-30', min_magnitude: 5 });
    await earthquakeSearchEvents.handler(input, ctx);

    const echo = getEnrichment(ctx).queryEcho as Record<string, unknown>;
    expect(echo).toMatchObject({
      start_time: new Date(new Date('2026-06-30').getTime() - 30 * 86_400_000).toISOString(),
      end_time: '2026-06-30T00:00:00',
      min_magnitude: 5,
      source: 'usgs',
      limit: 15,
      order_by: 'time',
    });
  });

  it('populates queryEcho on the empty-result path too', async () => {
    mockUsgsSearch.mockResolvedValue({ events: [], count: 0 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ min_magnitude: 9.5 });
    await earthquakeSearchEvents.handler(input, ctx);

    const echo = getEnrichment(ctx).queryEcho as Record<string, unknown>;
    expect(echo).toBeDefined();
    expect(echo.min_magnitude).toBe(9.5);
    expect(echo.source).toBe('usgs');
  });

  it('includes USGS-only filters in the echo for source=usgs', async () => {
    mockUsgsSearch.mockResolvedValue({ events: [], count: 0 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({
      alert_level: 'yellow',
      min_felt: 10,
      min_significance: 600,
    });
    await earthquakeSearchEvents.handler(input, ctx);

    const echo = getEnrichment(ctx).queryEcho as Record<string, unknown>;
    expect(echo).toMatchObject({ alert_level: 'yellow', min_felt: 10, min_significance: 600 });
  });

  it('omits USGS-only filters from the echo for source=emsc (not sent upstream)', async () => {
    mockEmscSearch.mockResolvedValue({ events: [], count: 0 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({
      source: 'emsc',
      alert_level: 'yellow',
      min_felt: 10,
      min_significance: 600,
    });
    await earthquakeSearchEvents.handler(input, ctx);

    const echo = getEnrichment(ctx).queryEcho as Record<string, unknown>;
    expect(echo.source).toBe('emsc');
    expect(echo).not.toHaveProperty('alert_level');
    expect(echo).not.toHaveProperty('min_felt');
    expect(echo).not.toHaveProperty('min_significance');
  });

  it('echoes the offset when one was sent upstream', async () => {
    mockUsgsSearch.mockResolvedValue({ events: [sampleEvent], count: 1 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ offset: 101 });
    await earthquakeSearchEvents.handler(input, ctx);

    const echo = getEnrichment(ctx).queryEcho as Record<string, unknown>;
    expect(echo.offset).toBe(101);
  });

  it('omits offset from the echo when the caller omitted it', async () => {
    mockUsgsSearch.mockResolvedValue({ events: [sampleEvent], count: 1 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({});
    await earthquakeSearchEvents.handler(input, ctx);

    const echo = getEnrichment(ctx).queryEcho as Record<string, unknown>;
    expect(echo).not.toHaveProperty('offset');
  });

  it('renders queryEcho as a markdown trailer line, not a JSON blob', () => {
    const render = earthquakeSearchEvents.enrichmentTrailer?.queryEcho?.render;
    expect(render).toBeDefined();
    const text = render!({
      start_time: '2026-05-31T00:00:00.000Z',
      source: 'usgs',
      limit: 100,
      order_by: 'time',
    });
    expect(text).toContain('**Query echo:**');
    expect(text).toContain('start_time=2026-05-31T00:00:00.000Z');
    expect(text).toContain('limit=100');
  });
});

describe('earthquakeSearchEvents — offset paging (issue #19)', () => {
  let mockUsgsSearch: ReturnType<typeof vi.fn>;
  let mockEmscSearch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockUsgsSearch = vi.fn();
    mockEmscSearch = vi.fn();
    vi.spyOn(usgsModule, 'getUsgsService').mockReturnValue({
      searchEvents: mockUsgsSearch,
    } as unknown as usgsModule.UsgsService);
    vi.spyOn(emscModule, 'getEmscService').mockReturnValue({
      searchEvents: mockEmscSearch,
    } as unknown as emscModule.EmscService);
  });

  it('rejects offset=0 — both upstream APIs count from 1', () => {
    expect(() => earthquakeSearchEvents.input.parse({ offset: 0 })).toThrow();
  });

  it('accepts offset=1 as the first match', () => {
    expect(earthquakeSearchEvents.input.parse({ offset: 1 }).offset).toBe(1);
  });

  it('forwards offset to the USGS service', async () => {
    mockUsgsSearch.mockResolvedValue({ events: [], count: 0 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ offset: 20001, limit: 20000 });
    await earthquakeSearchEvents.handler(input, ctx);

    expect(mockUsgsSearch).toHaveBeenCalledWith(
      expect.objectContaining({ offset: 20001, limit: 1000 }),
      ctx,
    );
  });

  it('forwards offset to the EMSC service', async () => {
    mockEmscSearch.mockResolvedValue({ events: [], count: 0 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ source: 'emsc', offset: 5001 });
    await earthquakeSearchEvents.handler(input, ctx);

    expect(mockEmscSearch).toHaveBeenCalledWith(expect.objectContaining({ offset: 5001 }), ctx);
  });

  it('omits offset from the upstream params when the caller did not page', async () => {
    mockUsgsSearch.mockResolvedValue({ events: [], count: 0 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({});
    await earthquakeSearchEvents.handler(input, ctx);

    expect(mockUsgsSearch.mock.calls[0]?.[0]).not.toHaveProperty('offset');
  });

  it('surfaces nextOffset when a capped result leaves events unretrieved', async () => {
    const events = Array.from({ length: 5 }, (_, i) => ({ ...sampleEvent, id: `us${i}` }));
    mockUsgsSearch.mockResolvedValue({ events, count: 5, totalCount: 4821 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ limit: 5 });
    await earthquakeSearchEvents.handler(input, ctx);

    expect(getEnrichment(ctx).truncated).toBe(true);
    expect(getEnrichment(ctx).nextOffset).toBe(6);
  });

  it('advances nextOffset from the requested offset, not from 1', async () => {
    const events = Array.from({ length: 5 }, (_, i) => ({ ...sampleEvent, id: `us${i}` }));
    mockUsgsSearch.mockResolvedValue({ events, count: 5, totalCount: 4821 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ limit: 5, offset: 101 });
    await earthquakeSearchEvents.handler(input, ctx);

    expect(getEnrichment(ctx).nextOffset).toBe(106);
  });

  it('omits nextOffset on a full page that exactly exhausts the match set', async () => {
    const events = Array.from({ length: 5 }, (_, i) => ({ ...sampleEvent, id: `us${i}` }));
    mockUsgsSearch.mockResolvedValue({ events, count: 5, totalCount: 10 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ limit: 5, offset: 6 });
    await earthquakeSearchEvents.handler(input, ctx);

    expect(getEnrichment(ctx).truncated).toBeUndefined();
    expect(getEnrichment(ctx).nextOffset).toBeUndefined();
  });

  it('omits nextOffset when the page was not capped', async () => {
    mockUsgsSearch.mockResolvedValue({ events: [sampleEvent], count: 1 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ limit: 100 });
    await earthquakeSearchEvents.handler(input, ctx);

    expect(getEnrichment(ctx).nextOffset).toBeUndefined();
  });

  it('truncation notice names offset as the next step, never "increase limit"', async () => {
    const events = Array.from({ length: 1000 }, (_, i) => ({ ...sampleEvent, id: `us${i}` }));
    mockUsgsSearch.mockResolvedValue({ events, count: 1000, totalCount: 78820 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ limit: 20000 });
    const result = await earthquakeSearchEvents.handler(input, ctx);

    const notice = getEnrichment(ctx).notice as string;
    expect(notice).toContain(`offset=${1 + result.count}`);
    expect(notice).not.toContain('increase limit');
  });

  it('truncation notice without a known total still names the next offset', async () => {
    const events = Array.from({ length: 5 }, (_, i) => ({ ...sampleEvent, id: `us${i}` }));
    mockUsgsSearch.mockResolvedValue({ events, count: 5 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ limit: 5 });
    await earthquakeSearchEvents.handler(input, ctx);

    const notice = getEnrichment(ctx).notice as string;
    expect(notice).toContain('offset=6');
    expect(notice).not.toContain('increase limit');
  });

  it('an empty page past the end directs callers back to a lower offset', async () => {
    mockUsgsSearch.mockResolvedValue({ events: [], count: 0 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ offset: 90001 });
    await earthquakeSearchEvents.handler(input, ctx);

    const notice = getEnrichment(ctx).notice as string;
    expect(notice).toBe('No events at offset 90001. Lower offset, or omit it for the first page.');
  });
});

describe('earthquakeSearchEvents — ignored USGS-only filters for EMSC (issue #16)', () => {
  let mockUsgsSearch: ReturnType<typeof vi.fn>;
  let mockEmscSearch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockUsgsSearch = vi.fn().mockResolvedValue({ events: [sampleEvent], count: 1 });
    mockEmscSearch = vi.fn().mockResolvedValue({ events: [emscEvent], count: 1 });
    vi.spyOn(usgsModule, 'getUsgsService').mockReturnValue({
      searchEvents: mockUsgsSearch,
    } as unknown as usgsModule.UsgsService);
    vi.spyOn(emscModule, 'getEmscService').mockReturnValue({
      searchEvents: mockEmscSearch,
    } as unknown as emscModule.EmscService);
  });

  it('names alert_level when an EMSC query supplies it', async () => {
    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({
      source: 'emsc',
      min_magnitude: 4.5,
      alert_level: 'red',
    });
    await earthquakeSearchEvents.handler(input, ctx);

    expect(getEnrichment(ctx).ignoredFilters).toEqual(['alert_level']);
  });

  it('names every dropped filter, in schema order', async () => {
    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({
      source: 'emsc',
      alert_level: 'yellow',
      min_felt: 10,
      min_significance: 600,
    });
    await earthquakeSearchEvents.handler(input, ctx);

    expect(getEnrichment(ctx).ignoredFilters).toEqual([
      'alert_level',
      'min_felt',
      'min_significance',
    ]);
  });

  it('names min_felt alone', async () => {
    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ source: 'emsc', min_felt: 25 });
    await earthquakeSearchEvents.handler(input, ctx);

    expect(getEnrichment(ctx).ignoredFilters).toEqual(['min_felt']);
  });

  it('names min_significance alone', async () => {
    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ source: 'emsc', min_significance: 600 });
    await earthquakeSearchEvents.handler(input, ctx);

    expect(getEnrichment(ctx).ignoredFilters).toEqual(['min_significance']);
  });

  it('stays absent for a USGS query, where the filters are applied', async () => {
    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({
      alert_level: 'yellow',
      min_felt: 10,
      min_significance: 600,
    });
    await earthquakeSearchEvents.handler(input, ctx);

    expect(getEnrichment(ctx).ignoredFilters).toBeUndefined();
  });

  it('stays absent for an EMSC query that supplies no USGS-only filter', async () => {
    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ source: 'emsc', min_magnitude: 4.5 });
    await earthquakeSearchEvents.handler(input, ctx);

    expect(getEnrichment(ctx).ignoredFilters).toBeUndefined();
  });

  it('renders the dropped filters into content[] with the consequence spelled out', () => {
    const render = earthquakeSearchEvents.enrichmentTrailer?.ignoredFilters?.render;
    expect(render).toBeDefined();

    const text = render!(['alert_level', 'min_felt']);
    expect(text).toContain('alert_level');
    expect(text).toContain('min_felt');
    expect(text).toContain('not sent upstream');
    expect(text).toContain('NOT constrained');
    expect(text).toContain('source=usgs');
  });
});

describe('earthquakeSearchEvents — upstream 4xx reason reaches the caller (issue #26)', () => {
  let mockUsgsSearch: ReturnType<typeof vi.fn>;
  let mockEmscSearch: ReturnType<typeof vi.fn>;

  /** The shape fetchWithTimeout throws on a non-2xx: status-mapped code, body in data. */
  const upstreamError = (status: number, body: string) =>
    new McpError(
      status >= 500 ? JsonRpcErrorCode.ServiceUnavailable : JsonRpcErrorCode.InvalidParams,
      `Fetch failed for https://earthquake.usgs.gov/fdsnws/event/1/query?…. Status: ${status}`,
      { status, statusText: 'Bad Request', body, errorSource: 'FetchHttpError' },
    );

  const usgsBody = `Error 400: Bad Request

Bad starttime value "2026-01-01T00:00:00+25:00". Valid values are ISO-8601 timestamps.

Usage details are available from https://earthquake.usgs.gov/fdsnws/event/1

Request:
/fdsnws/event/1/query?format=geojson&amp;starttime=2026-01-01T00:00:00+25:00

Service version:
2.7.0
`;

  const emscBody = `Error 400: Request was not properly specified: start or starttime used a bad format

Request:
http://ws2/query?format=json&start=2026-01-01T00:00:00+25:00

Service version: v 2.2
`;

  beforeEach(() => {
    mockUsgsSearch = vi.fn();
    mockEmscSearch = vi.fn();
    vi.spyOn(usgsModule, 'getUsgsService').mockReturnValue({
      searchEvents: mockUsgsSearch,
    } as unknown as usgsModule.UsgsService);
    vi.spyOn(emscModule, 'getEmscService').mockReturnValue({
      searchEvents: mockEmscSearch,
    } as unknown as emscModule.EmscService);
  });

  it('folds the USGS reason into the message, which is what content[] renders', async () => {
    mockUsgsSearch.mockRejectedValue(upstreamError(400, usgsBody));

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({
      start_time: '2026-01-01T00:00:00+25:00',
      limit: 5,
    });
    const err = (await Promise.resolve(earthquakeSearchEvents.handler(input, ctx)).catch(
      (e) => e,
    )) as McpError;

    expect(err.message).toContain('Bad starttime value "2026-01-01T00:00:00+25:00"');
    expect(err.message).toContain('ISO-8601');
    expect(err.message).toContain('USGS');
  });

  it('bounds the folded USGS reason — no usage URL, timestamp, or service version', async () => {
    mockUsgsSearch.mockRejectedValue(upstreamError(400, usgsBody));

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ start_time: '2026-01-01T00:00:00+25:00' });
    const err = (await Promise.resolve(earthquakeSearchEvents.handler(input, ctx)).catch(
      (e) => e,
    )) as McpError;

    expect(err.message).not.toContain('Usage details');
    expect(err.message).not.toContain('Service version');
    expect(err.message).not.toContain('2.7.0');
  });

  it('carries the contract recovery hint and status in structuredContent data', async () => {
    mockUsgsSearch.mockRejectedValue(upstreamError(400, usgsBody));

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ start_time: '2026-01-01T00:00:00+25:00' });

    await expect(earthquakeSearchEvents.handler(input, ctx)).rejects.toMatchObject({
      code: JsonRpcErrorCode.InvalidParams,
      data: {
        reason: 'upstream_rejected',
        status: 400,
        recovery: { hint: expect.stringContaining('offending parameter') },
      },
    });
  });

  it('does the same for EMSC, whose 400 is worded differently', async () => {
    mockEmscSearch.mockRejectedValue(upstreamError(400, emscBody));

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({
      source: 'emsc',
      start_time: '2026-01-01T00:00:00+25:00',
    });
    const err = (await Promise.resolve(earthquakeSearchEvents.handler(input, ctx)).catch(
      (e) => e,
    )) as McpError;

    expect(err.message).toContain('EMSC rejected the query');
    expect(err.message).toContain('start or starttime used a bad format');
    expect(err.message).not.toContain('ws2');
    expect((err.data as { reason?: string }).reason).toBe('upstream_rejected');
  });

  it('leaves a 5xx on the source_unavailable contract', async () => {
    mockUsgsSearch.mockRejectedValue(upstreamError(503, 'Error 503: Service Unavailable'));

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ min_magnitude: 5 });

    await expect(earthquakeSearchEvents.handler(input, ctx)).rejects.toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'source_unavailable', recovery: { hint: expect.any(String) } },
    });
  });

  it('rethrows an error with no upstream body unchanged', async () => {
    mockUsgsSearch.mockRejectedValue(new Error('socket hang up'));

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ min_magnitude: 5 });

    await expect(earthquakeSearchEvents.handler(input, ctx)).rejects.toThrow('socket hang up');
  });
});

describe('earthquakeSearchEvents — query_too_broad contract removed (issue #20)', () => {
  it('no longer declares a query_too_broad error contract', () => {
    const reasons = earthquakeSearchEvents.errors?.map((e) => e.reason) ?? [];
    expect(reasons).not.toContain('query_too_broad');
    expect(reasons).toEqual(expect.arrayContaining(['invalid_radius', 'source_unavailable']));
  });

  it('does not describe the 20,000 cap as a hard ceiling', () => {
    expect(earthquakeSearchEvents.description).toContain('offset');
    expect(earthquakeSearchEvents.description).not.toContain('Results are capped at 20,000');
  });
});

describe('earthquakeSearchEvents — EMSC described as a global catalog (issue #23)', () => {
  const sourceDescription = () =>
    earthquakeSearchEvents.input.shape.source.description ??
    earthquakeSearchEvents.input.shape.source.def.innerType?.description ??
    '';

  it('does not scope the EMSC catalog to a region', () => {
    expect(earthquakeSearchEvents.description).not.toContain('European-Mediterranean, independent');
    expect(sourceDescription()).not.toContain('covers the European-Mediterranean region');
    expect(sourceDescription()).not.toContain('European-focused');
  });

  it('names EMSC as global and attributes it to the operating organization', () => {
    expect(earthquakeSearchEvents.description).toContain('independent global');
    expect(sourceDescription()).toContain('global');
    expect(sourceDescription()).toContain('European-Mediterranean Seismological Centre');
  });

  it('keeps the caveats that are genuinely EMSC-specific', () => {
    const text = sourceDescription();
    expect(text).toContain('PAGER');
    expect(text).not.toContain('USGS IDs only');
    expect(text).toContain('earthquake_get_event accepts IDs from either source');
    expect(text).toContain('densest');
  });

  it('leaves usgs as the default source', () => {
    expect(earthquakeSearchEvents.input.parse({}).source).toBe('usgs');
  });
});

describe('earthquakeSearchEvents — failed total-count leg is disclosed (issue #36)', () => {
  let mockUsgsSearch: ReturnType<typeof vi.fn>;
  let mockEmscSearch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockUsgsSearch = vi.fn();
    mockEmscSearch = vi.fn();
    vi.spyOn(usgsModule, 'getUsgsService').mockReturnValue({
      searchEvents: mockUsgsSearch,
    } as unknown as usgsModule.UsgsService);
    vi.spyOn(emscModule, 'getEmscService').mockReturnValue({
      searchEvents: mockEmscSearch,
    } as unknown as emscModule.EmscService);
  });

  /** A filled page whose count sub-call failed — what both services now report. */
  function cappedPageWithFailedCount(event: EarthquakeEventOutput) {
    return {
      events: Array.from({ length: 5 }, (_, i) => ({ ...event, id: `${event.id}-${i}` })),
      count: 5,
      countUnavailable: true as const,
    };
  }

  it.each([
    ['usgs', () => mockUsgsSearch],
    ['emsc', () => mockEmscSearch],
  ])('flags the failed count on source=%s', async (source, getMock) => {
    getMock().mockResolvedValue(
      cappedPageWithFailedCount(source === 'emsc' ? emscEvent : sampleEvent),
    );

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ source, limit: 5 });
    const result = await earthquakeSearchEvents.handler(input, ctx);

    // The successful event page is preserved untouched.
    expect(result.count).toBe(5);
    expect(result.events).toHaveLength(5);

    const enrichment = getEnrichment(ctx);
    expect(enrichment.countUnavailable).toBe(true);
    expect(enrichment.totalCount).toBeUndefined();
    expect(enrichment.truncated).toBe(true);
    expect(enrichment.nextOffset).toBe(6);
  });

  it('names the count lookup as failed instead of offering it as routine advice', async () => {
    mockUsgsSearch.mockResolvedValue(cappedPageWithFailedCount(sampleEvent));

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    await earthquakeSearchEvents.handler(earthquakeSearchEvents.input.parse({ limit: 5 }), ctx);

    const notice = getEnrichment(ctx).notice as string;
    expect(notice).toContain('failed');
    expect(notice).not.toContain(
      'or use earthquake_count_events to get the total match count first',
    );
    // The page is still navigable — the recovery step survives.
    expect(notice).toContain('offset=6');
  });

  it('does not claim the total is known when the count failed', async () => {
    mockUsgsSearch.mockResolvedValue(cappedPageWithFailedCount(sampleEvent));

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    await earthquakeSearchEvents.handler(earthquakeSearchEvents.input.parse({ limit: 5 }), ctx);

    const notice = getEnrichment(ctx).notice as string;
    expect(notice).not.toMatch(/of \d+ matches/);
    expect(notice).toMatch(/unknown|may/);
  });

  it('still advances paging from the requested offset when the count failed', async () => {
    mockUsgsSearch.mockResolvedValue(cappedPageWithFailedCount(sampleEvent));

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    await earthquakeSearchEvents.handler(
      earthquakeSearchEvents.input.parse({ limit: 5, offset: 101 }),
      ctx,
    );

    const enrichment = getEnrichment(ctx);
    expect(enrichment.countUnavailable).toBe(true);
    expect(enrichment.nextOffset).toBe(106);
    expect(enrichment.notice as string).toContain('offset=106');
  });

  it('leaves the flag off when the count succeeded', async () => {
    const events = Array.from({ length: 5 }, (_, i) => ({ ...sampleEvent, id: `us${i}` }));
    mockUsgsSearch.mockResolvedValue({ events, count: 5, totalCount: 4821 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    await earthquakeSearchEvents.handler(earthquakeSearchEvents.input.parse({ limit: 5 }), ctx);

    const enrichment = getEnrichment(ctx);
    expect(enrichment.countUnavailable).toBeUndefined();
    expect(enrichment.totalCount).toBe(4821);
    expect(enrichment.notice as string).toContain('4821');
  });

  it('leaves the flag off on a short page, where no count was ever attempted', async () => {
    mockUsgsSearch.mockResolvedValue({ events: [sampleEvent], count: 1 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    await earthquakeSearchEvents.handler(earthquakeSearchEvents.input.parse({ limit: 5 }), ctx);

    const enrichment = getEnrichment(ctx);
    expect(enrichment.countUnavailable).toBeUndefined();
    expect(enrichment.truncated).toBeUndefined();
    expect(enrichment.notice).toBeUndefined();
  });

  it('leaves the flag off on an empty result', async () => {
    mockUsgsSearch.mockResolvedValue({ events: [], count: 0 });

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    await earthquakeSearchEvents.handler(earthquakeSearchEvents.input.parse({ limit: 5 }), ctx);

    expect(getEnrichment(ctx).countUnavailable).toBeUndefined();
  });

  it('discloses the failure in content[] as well as structuredContent', async () => {
    mockUsgsSearch.mockResolvedValue(cappedPageWithFailedCount(sampleEvent));

    const result = await runToolContract(
      earthquakeSearchEvents,
      { limit: 5 },
      { context: { errors: earthquakeSearchEvents.errors } },
    );

    const structured = result.structuredContent as Record<string, unknown>;
    expect(structured.countUnavailable).toBe(true);
    expect(structured.totalCount).toBeUndefined();

    const text = (result.content as { type: string; text?: string }[])
      .map((block) => block.text ?? '')
      .join('\n');
    expect(text).toContain('count');
    expect(text).toMatch(/failed/);
    expect(text).not.toContain('or use earthquake_count_events to get the total match count first');
  });

  it('does not promise a total the tool cannot always deliver', () => {
    const description = earthquakeSearchEvents.description;
    expect(description).toContain('totalCount is the full match total when known');
    // The paging sentence named totalCount as unconditional before #36.
    expect(description).toContain('countUnavailable');
    expect(description).toMatch(/total is unknown/);
  });

  it('renders no count-failure text on a normal capped page', async () => {
    const events = Array.from({ length: 5 }, (_, i) => ({ ...sampleEvent, id: `us${i}` }));
    mockUsgsSearch.mockResolvedValue({ events, count: 5, totalCount: 4821 });

    const result = await runToolContract(
      earthquakeSearchEvents,
      { limit: 5 },
      { context: { errors: earthquakeSearchEvents.errors } },
    );

    const text = (result.content as { type: string; text?: string }[])
      .map((block) => block.text ?? '')
      .join('\n');
    expect(text).not.toMatch(/count lookup failed/i);
    expect(text).toContain('4821');
  });
});

/** Every text block of a tool result, joined. */
const contentText = (result: { content?: unknown }) =>
  ((result.content ?? []) as { text?: string }[]).map((block) => block.text ?? '').join('\n');

describe('earthquakeSearchEvents — min_mmi and min_cdi (issue #65)', () => {
  let mockUsgsSearch: ReturnType<typeof vi.fn>;
  let mockEmscSearch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockUsgsSearch = vi.fn().mockResolvedValue({ events: [sampleEvent], count: 1 });
    mockEmscSearch = vi.fn().mockResolvedValue({ events: [emscEvent], count: 1 });
    vi.spyOn(usgsModule, 'getUsgsService').mockReturnValue({
      searchEvents: mockUsgsSearch,
    } as unknown as usgsModule.UsgsService);
    vi.spyOn(emscModule, 'getEmscService').mockReturnValue({
      searchEvents: mockEmscSearch,
    } as unknown as emscModule.EmscService);
  });

  it('passes both to USGS and echoes them on both surfaces', async () => {
    const result = await runToolContract(earthquakeSearchEvents, { min_mmi: 7, min_cdi: 6.5 });

    expect(mockUsgsSearch.mock.calls[0]?.[0]).toMatchObject({ minMmi: 7, minCdi: 6.5 });
    expect(result.structuredContent).toMatchObject({ queryEcho: { min_mmi: 7, min_cdi: 6.5 } });
    expect(result.structuredContent).not.toHaveProperty('ignoredFilters');
    expect(contentText(result)).toContain('min_mmi=7');
    expect(contentText(result)).toContain('min_cdi=6.5');
  });

  it('names both as ignored on EMSC and keeps them out of the echo', async () => {
    const result = await runToolContract(earthquakeSearchEvents, {
      source: 'emsc',
      min_mmi: 7,
      min_cdi: 6.5,
    });

    expect(result.structuredContent).toMatchObject({ ignoredFilters: ['min_cdi', 'min_mmi'] });
    const echo = (result.structuredContent as { queryEcho: object }).queryEcho;
    expect(echo).not.toHaveProperty('min_mmi');
    expect(echo).not.toHaveProperty('min_cdi');
    expect(contentText(result)).toContain('min_cdi, min_mmi');
    expect(contentText(result)).not.toContain('min_mmi=');
  });
});

describe('earthquakeSearchEvents — an empty first page names the type value USGS does not list (issue #66)', () => {
  const USGS = 'https://earthquake.usgs.gov';
  const QUERY = '/fdsnws/event/1/query';
  const VOCABULARY = '/fdsnws/event/1/application.json';
  const BROADEN =
    'No events matched the query. Try broadening the time range, lowering min_magnitude, or expanding the radius.';
  let mockEmscSearch: ReturnType<typeof vi.fn>;

  /** A raw USGS feature the real adapter normalizes. */
  const rawFeature = {
    type: 'Feature',
    id: 'us1',
    geometry: { type: 'Point', coordinates: [139.65, 35.68, 35] },
    properties: {
      mag: 5,
      magType: 'mww',
      place: 'Japan',
      time: 1767225600000,
      updated: 1767225600000,
    },
  };

  /**
   * Run the real USGS adapter against a fetch fake: the query endpoint answers `features`, the
   * vocabulary endpoint `vocabulary` (the captured document by default), and any other URL
   * rejects. Every path is recorded, so a test reads the upstream traffic rather than trusting
   * the fake to complain.
   */
  function stubUsgs(
    features: object[] = [],
    vocabulary: () => Response = () => new Response(fixture('application.json')),
  ) {
    const paths: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        paths.push(url.origin === USGS ? url.pathname : url.href);
        if (url.origin === USGS && url.pathname === QUERY)
          return Response.json({ type: 'FeatureCollection', features, metadata: {} });
        if (url.origin === USGS && url.pathname === VOCABULARY) return vocabulary();
        throw new Error(`unexpected fetch ${url.href}`);
      }),
    );
    return paths;
  }

  beforeEach(() => {
    // A fresh service per test, so no vocabulary is cached from an earlier one.
    vi.spyOn(usgsModule, 'getUsgsService').mockReturnValue(
      new usgsModule.UsgsService({} as AppConfig, {} as StorageService, USGS, 5000),
    );
    mockEmscSearch = vi.fn().mockResolvedValue({ events: [], count: 0 });
    vi.spyOn(emscModule, 'getEmscService').mockReturnValue({
      searchEvents: mockEmscSearch,
    } as unknown as emscModule.EmscService);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('replaces the broadening advice with the unlisted value on both surfaces', async () => {
    const paths = stubUsgs();
    const result = await runToolContract(earthquakeSearchEvents, {
      start_time: '2026-01-01',
      end_time: '2026-11-01',
      min_magnitude: 2,
      event_type: 'quake',
    });

    const notice =
      'No events matched the query. event_type "quake" is not a listed USGS event type. USGS matches an unlisted value against no events.';
    expect(result.structuredContent).toMatchObject({ count: 0, totalCount: 0, notice });
    expect(contentText(result)).toContain(`> ${notice}`);
    expect(paths).toEqual([QUERY, VOCABULARY]);
  });

  it('sends the clamp and vocabulary sentences as one notice', async () => {
    stubUsgs();
    const result = await runToolContract(earthquakeSearchEvents, {
      limit: 5000,
      event_type: 'earthquake,quake',
      magnitude_type: 'm_ww',
      product_type: 'finite_fault',
    });

    const notice =
      'Requested limit 5000; applied limit 1000, the per-call cap. No events matched the query. event_type "quake" is not a listed USGS event type. magnitude_type "m_ww" is not a listed USGS magnitude type; did you mean "mww"? product_type "finite_fault" is not a listed USGS product type; did you mean "finite-fault"? USGS matches an unlisted value against no events.';
    expect((result.structuredContent as { notice: string }).notice).toBe(notice);
    expect(contentText(result)).toContain(`> ${notice}`);
  });

  it('keeps the broadening advice when every supplied value is listed', async () => {
    const paths = stubUsgs();
    const result = await runToolContract(earthquakeSearchEvents, { event_type: 'Quarry Blast' });

    expect((result.structuredContent as { notice: string }).notice).toBe(BROADEN);
    expect(paths).toEqual([QUERY, VOCABULARY]);
  });

  it('returns the empty page as before when the lookup fails', async () => {
    const paths = stubUsgs([], () => new Response('Error 503', { status: 503 }));
    const result = await runToolContract(earthquakeSearchEvents, { event_type: 'quake' });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ count: 0, totalCount: 0, notice: BROADEN });
    expect(contentText(result)).not.toContain('not a listed');
    expect(paths).toEqual([QUERY, VOCABULARY]);
  });

  it.each([
    ['a nonempty page', [rawFeature], {}],
    ['an empty later page', [], { offset: 21 }],
  ])('makes no lookup for %s', async (_label, features, args) => {
    const paths = stubUsgs(features);
    const result = await runToolContract(earthquakeSearchEvents, { event_type: 'quake', ...args });

    expect(paths).toEqual([QUERY]);
    expect(JSON.stringify(result.structuredContent)).not.toContain('not a listed');
  });

  it('makes no lookup for an EMSC search', async () => {
    const paths = stubUsgs();
    const result = await runToolContract(earthquakeSearchEvents, {
      source: 'emsc',
      magnitude_type: 'ml',
    });

    expect(paths).toEqual([]);
    expect((result.structuredContent as { notice: string }).notice).toBe(BROADEN);
  });

  it.each(['mww', 'Mww', 'MWW'])(
    'points EMSC %s empty first page to "mw" on both surfaces and preserves queryEcho (issue #78)',
    async (magnitude_type) => {
      const paths = stubUsgs();
      const result = await runToolContract(earthquakeSearchEvents, {
        source: 'emsc',
        magnitude_type,
      });

      const notice =
        'No events matched the query. EMSC has no "mww" magnitude_type and matches types case-sensitively. Try "mw" for moment magnitude.';
      expect(result.structuredContent).toMatchObject({
        count: 0,
        queryEcho: { magnitude_type },
        notice,
      });
      expect(contentText(result)).toContain(`> ${notice}`);
      expect(paths).toEqual([]);
    },
  );

  it('joins EMSC "mww" guidance after a limit clamp on an empty first page (issue #78)', async () => {
    const paths = stubUsgs();
    const result = await runToolContract(earthquakeSearchEvents, {
      source: 'emsc',
      magnitude_type: 'Mww',
      limit: 5000,
    });

    const notice =
      'Requested limit 5000; applied limit 1000, the per-call cap. No events matched the query. EMSC has no "mww" magnitude_type and matches types case-sensitively. Try "mw" for moment magnitude.';
    expect(result.structuredContent).toMatchObject({
      count: 0,
      queryEcho: { magnitude_type: 'Mww', limit: 1000 },
      notice,
    });
    expect(contentText(result)).toContain(`> ${notice}`);
    expect(paths).toEqual([]);
  });

  it('keeps the paging notice for an empty later EMSC page with Mww (issue #78)', async () => {
    const result = await runToolContract(earthquakeSearchEvents, {
      source: 'emsc',
      magnitude_type: 'Mww',
      offset: 21,
    });

    const notice = 'No events at offset 21. Lower offset, or omit it for the first page.';
    expect(result.structuredContent).toMatchObject({
      count: 0,
      queryEcho: { magnitude_type: 'Mww', offset: 21 },
      notice,
    });
    expect(contentText(result)).toContain(`> ${notice}`);
  });

  it('flags an unlisted event_type member on a nonzero first USGS page on both surfaces (issue #80)', async () => {
    const paths = stubUsgs([rawFeature]);
    const result = await runToolContract(earthquakeSearchEvents, {
      event_type: 'earthquake,*explosin*',
    });

    const rawNotice =
      'event_type "*explosin*" is not a listed USGS event type. USGS matches an unlisted value against no events.';
    const escapedNotice =
      'event_type "\\*explosin\\*" is not a listed USGS event type. USGS matches an unlisted value against no events.';
    expect(result.structuredContent).toMatchObject({ count: 1, notice: rawNotice });
    expect(contentText(result)).toContain(`> ${escapedNotice}`);
    expect(paths).toEqual([QUERY, VOCABULARY]);
  });

  it('composes clamp, unlisted comma event_type, and paging notices into one notice on a nonzero first page (issue #80)', async () => {
    const COUNT = '/fdsnws/event/1/count';
    const fullPage = Array.from({ length: 1000 }, (_, i) => ({ ...rawFeature, id: `us${i}` }));
    const paths: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        paths.push(url.origin === USGS ? url.pathname : url.href);
        if (url.origin === USGS && url.pathname === QUERY)
          return Response.json({ type: 'FeatureCollection', features: fullPage, metadata: {} });
        if (url.origin === USGS && url.pathname === COUNT)
          return Response.json({ count: 1500, maxAllowed: 20000 });
        if (url.origin === USGS && url.pathname === VOCABULARY)
          return new Response(fixture('application.json'));
        throw new Error(`unexpected fetch ${url.href}`);
      }),
    );

    const result = await runToolContract(earthquakeSearchEvents, {
      limit: 5000,
      offset: 1,
      event_type: 'earthquake,explosin',
    });

    const notice =
      'Requested limit 5000; applied limit 1000, the per-call cap. event_type "explosin" is not a listed USGS event type. USGS matches an unlisted value against no events. Showing events 1–1000 of 1500 matches. Call again with offset=1001 and the same filters, source, limit and order_by for the next page.';
    expect(result.structuredContent).toMatchObject({
      count: 1000,
      totalCount: 1500,
      truncated: true,
      nextOffset: 1001,
      notice,
    });
    expect(contentText(result)).toContain(`> ${notice}`);
    expect(paths).toEqual([QUERY, COUNT, VOCABULARY]);
  });

  it.each(['earthquake,', ',earthquake', 'earthquake,,explosion'])(
    'emits no spurious empty-segment notice on a nonzero first USGS page for %j (issue #80)',
    async (event_type) => {
      const paths = stubUsgs([rawFeature]);
      const result = await runToolContract(earthquakeSearchEvents, { event_type });

      expect(result.structuredContent).toMatchObject({ count: 1 });
      expect(result.structuredContent).not.toHaveProperty('notice');
      expect(paths).toEqual([QUERY, VOCABULARY]);
    },
  );

  it('does not flag magnitude_type or product_type when checking a nonzero comma event_type (issue #80)', async () => {
    const paths = stubUsgs([rawFeature]);
    const result = await runToolContract(earthquakeSearchEvents, {
      event_type: 'earthquake,explosion',
      magnitude_type: 'future-scale',
      product_type: 'future-product',
    });

    expect(result.structuredContent).toMatchObject({ count: 1 });
    expect(result.structuredContent).not.toHaveProperty('notice');
    expect(paths).toEqual([QUERY, VOCABULARY]);
  });

  it.each([
    ['single-value magnitude_type', { magnitude_type: 'm_ww' }],
    ['single-value product_type', { product_type: 'moment_tensor' }],
    ['later page with comma event_type', { event_type: 'earthquake,explosin', offset: 2 }],
  ])(
    'makes no vocabulary lookup on a nonzero USGS page for %s (issue #80)',
    async (_label, args) => {
      const paths = stubUsgs([rawFeature]);
      const result = await runToolContract(earthquakeSearchEvents, args);

      expect(paths).toEqual([QUERY]);
      expect(JSON.stringify(result.structuredContent)).not.toContain('not a listed');
    },
  );

  it('makes no vocabulary lookup on a nonzero EMSC page with comma event_type (issue #80)', async () => {
    const paths = stubUsgs();
    mockEmscSearch.mockResolvedValue({ events: [sampleEvent], count: 1 });
    const result = await runToolContract(earthquakeSearchEvents, {
      source: 'emsc',
      event_type: 'earthquake,explosin',
    });

    expect(paths).toEqual([]);
    expect(result.structuredContent).toMatchObject({ count: 1, ignoredFilters: ['event_type'] });
    expect(result.structuredContent).not.toHaveProperty('notice');
  });

  it('returns the nonzero page unchanged when the comma event_type vocabulary lookup fails (issue #80)', async () => {
    const paths = stubUsgs([rawFeature], () => new Response('Error 503', { status: 503 }));
    const result = await runToolContract(earthquakeSearchEvents, {
      event_type: 'earthquake,explosin',
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ count: 1 });
    expect(result.structuredContent).not.toHaveProperty('notice');
    expect(paths).toEqual([QUERY, VOCABULARY]);
  });

  it('propagates cancellation during a nonzero comma event_type vocabulary lookup (issue #80)', async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.origin === USGS && url.pathname === QUERY)
          return Promise.resolve(
            Response.json({ type: 'FeatureCollection', features: [rawFeature], metadata: {} }),
          );
        if (url.origin === USGS && url.pathname === VOCABULARY) {
          controller.abort();
          return hang(url, init);
        }
        return Promise.reject(new Error(`unexpected fetch ${url.href}`));
      }),
    );

    const result = await runToolContract(
      earthquakeSearchEvents,
      { event_type: 'earthquake,explosin' },
      { context: { signal: controller.signal } },
    );

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
    expect(contentText(result)).toContain('aborted');
  });

  it('describes EMSC "mw" guidance and nonzero comma event_type checks on enrichment.notice', () => {
    const desc = earthquakeSearchEvents.enrichment?.notice?.description ?? '';
    expect(desc).toContain('"mw"');
    expect(desc).toContain('"mww"');
    expect(desc).toContain('comma-separated');
    expect(desc).toContain('nonzero');
  });

  it('keeps the paging notice for an empty later EMSC page with a mixed-case filter', async () => {
    const result = await runToolContract(earthquakeSearchEvents, {
      source: 'emsc',
      magnitude_type: 'Mw',
      offset: 21,
    });

    const notice = 'No events at offset 21. Lower offset, or omit it for the first page.';
    expect(result.structuredContent).toMatchObject({
      count: 0,
      queryEcho: { magnitude_type: 'Mw', offset: 21 },
      notice,
    });
    expect(contentText(result)).toContain(`> ${notice}`);
  });

  it('combines EMSC case guidance with a clamped first page on both surfaces', async () => {
    const paths = stubUsgs();
    const result = await runToolContract(earthquakeSearchEvents, {
      source: 'emsc',
      magnitude_type: 'Mw',
      limit: 5000,
      offset: 1,
    });

    const notice =
      'Requested limit 5000; applied limit 1000, the per-call cap. No events matched the query. EMSC matches magnitude_type case-sensitively. Try "mw" if you meant the lowercase type.';
    expect(result.structuredContent).toMatchObject({
      count: 0,
      queryEcho: { magnitude_type: 'Mw', offset: 1, limit: 1000 },
      notice,
    });
    expect(contentText(result)).toContain(`> ${notice}`);
    expect(paths).toEqual([]);
  });

  it('gives the lookup only what remains of the search call deadline', async () => {
    vi.useFakeTimers();
    // A per-attempt timeout above what the deadline leaves, so only the shared deadline can
    // end the lookup; a fresh budget would carry the call to 95 s.
    vi.spyOn(usgsModule, 'getUsgsService').mockReturnValue(
      new usgsModule.UsgsService({} as AppConfig, {} as StorageService, USGS, 50_000),
    );
    const paths: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        paths.push(url.origin === USGS ? url.pathname : url.href);
        if (url.origin === USGS && url.pathname === QUERY)
          return new Promise<Response>((resolve) =>
            setTimeout(
              () =>
                resolve(Response.json({ type: 'FeatureCollection', features: [], metadata: {} })),
              45_000,
            ),
          );
        if (url.origin === USGS && url.pathname === VOCABULARY) return hang(url, init);
        return Promise.reject(new Error(`unexpected fetch ${url.href}`));
      }),
    );
    const started = Date.now();

    const pending = runToolContract(earthquakeSearchEvents, { event_type: 'quake' });
    await vi.runAllTimersAsync();
    const result = await pending;

    expect(paths).toEqual([QUERY, VOCABULARY]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(45_000);
    expect(Date.now() - started).toBeLessThanOrEqual(CALL_DEADLINE_MS);
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ count: 0, notice: BROADEN });
  });
});

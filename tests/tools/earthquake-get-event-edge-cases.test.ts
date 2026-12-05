/**
 * @fileoverview Edge-case and security tests for the earthquake-get-event tool.
 * @module tests/tools/earthquake-get-event-edge-cases.test
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { marked } from 'marked';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { earthquakeGetEvent } from '@/mcp-server/tools/definitions/earthquake-get-event.tool.js';
import type { EarthquakeEventOutput } from '@/mcp-server/tools/schemas.js';
import * as usgsModule from '@/services/usgs/usgs-service.js';

const reviewedEvent: EarthquakeEventOutput = {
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
  event_url: 'https://earthquake.usgs.gov/earthquakes/eventpage/ci38457511',
  detail_url: 'https://earthquake.usgs.gov/fdsnws/event/1/query?eventid=ci38457511&format=geojson',
};

describe('earthquakeGetEvent — input schema', () => {
  it.each(['', ' \r\n '])('rejects blank event_id %j', (event_id) => {
    expect(() => earthquakeGetEvent.input.parse({ event_id })).toThrow();
  });
  it('trims the event ID', () => {
    expect(earthquakeGetEvent.input.parse({ event_id: ' us1 ' }).event_id).toBe('us1');
  });
  it('requires event_id', () => {
    expect(() => earthquakeGetEvent.input.parse({})).toThrow();
  });

  it('accepts a typical USGS event ID string', () => {
    const input = earthquakeGetEvent.input.parse({ event_id: 'ci38457511' });
    expect(input.event_id).toBe('ci38457511');
  });

  it('accepts short event IDs', () => {
    const input = earthquakeGetEvent.input.parse({ event_id: 'ab12' });
    expect(input.event_id).toBe('ab12');
  });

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
    ['https://earthquake.usgs.gov/earthquakes/eventpage/us70004bn0/executive', 'us70004bn0'],
  ])('extracts event_id from USGS URL %s (issue #83)', (event_id, expected) => {
    expect(earthquakeGetEvent.input.parse({ event_id }).event_id).toBe(expected);
  });

  it.each([
    'https://example.com/eventpage/ci38457511',
    'https://earthquake.usgs.gov/',
    'https://earthquake.usgs.gov/earthquakes/eventpage/',
    'https://earthquake.usgs.gov/earthquakes/eventpage/.',
    'https://earthquake.usgs.gov/earthquakes/eventpage/..',
    'https://earthquake.usgs.gov/earthquakes/eventpage/%2e%2e',
    'https://earthquake.usgs.gov/earthquakes/eventpage/ci38457511%20bad',
    'https://user:pass@earthquake.usgs.gov/earthquakes/eventpage/ci38457511',
    'https://earthquake.usgs.gov:8443/earthquakes/eventpage/ci38457511',
    'https://earthquake.usgs.gov:443/earthquakes/eventpage/ci38457511',
    'http://earthquake.usgs.gov:80/earthquakes/eventpage/ci38457511',
    'ftp://earthquake.usgs.gov/earthquakes/eventpage/ci38457511',
    'earthquake.usgs.gov/earthquakes/map/',
    'https://earthquake.usgs.gov/earthquakes/eventpage/20190706_0000043',
  ])('rejects invalid URL %s naming the accepted form (issue #83)', (event_id) => {
    const parsed = earthquakeGetEvent.input.safeParse({ event_id });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues[0]?.message).toContain(
        'https://earthquake.usgs.gov/earthquakes/eventpage/<id>',
      );
    }
  });
});

describe('earthquakeGetEvent — not_found error handling', () => {
  let mockGetEvent: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockGetEvent = vi.fn();
    vi.spyOn(usgsModule, 'getUsgsService').mockReturnValue({
      getEvent: mockGetEvent,
    } as unknown as usgsModule.UsgsService);
  });

  it('translates NotFound McpError to not_found contract failure', async () => {
    const { McpError, JsonRpcErrorCode } = await import('@cyanheads/mcp-ts-core/errors');
    mockGetEvent.mockRejectedValue(
      new McpError(JsonRpcErrorCode.NotFound, 'No earthquake event found for ID "zz99"', {
        eventId: 'zz99',
      }),
    );

    const ctx = createMockContext({ errors: earthquakeGetEvent.errors });
    const input = earthquakeGetEvent.input.parse({ event_id: 'zz99' });
    await expect(earthquakeGetEvent.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'not_found' },
    });
  });

  it('routes a service outage to source_unavailable, never to not_found (issue #28)', async () => {
    const { McpError, JsonRpcErrorCode } = await import('@cyanheads/mcp-ts-core/errors');
    mockGetEvent.mockRejectedValue(
      new McpError(JsonRpcErrorCode.ServiceUnavailable, 'USGS is down', {}),
    );

    const ctx = createMockContext({ errors: earthquakeGetEvent.errors });
    const input = earthquakeGetEvent.input.parse({ event_id: 'ci38457511' });
    const err = (await Promise.resolve(earthquakeGetEvent.handler(input, ctx)).catch(
      (e: unknown) => e,
    )) as {
      code: number;
      data: { reason?: string };
    };

    expect(err.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(err.data.reason).toBe('source_unavailable');
  });

  it('re-throws an undeclared McpError code unchanged', async () => {
    const { McpError, JsonRpcErrorCode } = await import('@cyanheads/mcp-ts-core/errors');
    const rateLimitedErr = new McpError(JsonRpcErrorCode.RateLimited, 'Slow down', {});
    mockGetEvent.mockRejectedValue(rateLimitedErr);

    const ctx = createMockContext({ errors: earthquakeGetEvent.errors });
    const input = earthquakeGetEvent.input.parse({ event_id: 'ci38457511' });
    const err = await Promise.resolve(earthquakeGetEvent.handler(input, ctx)).catch(
      (e: unknown) => e,
    );

    expect(err).toBe(rateLimitedErr);
  });
});

describe('earthquakeGetEvent — security', () => {
  let mockGetEvent: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockGetEvent = vi.fn();
    vi.spyOn(usgsModule, 'getUsgsService').mockReturnValue({
      getEvent: mockGetEvent,
    } as unknown as usgsModule.UsgsService);
  });

  it('handles injection-like event_id in not_found message without executing code', async () => {
    const { McpError, JsonRpcErrorCode } = await import('@cyanheads/mcp-ts-core/errors');
    const injectionId = "'; DROP TABLE events; --";
    mockGetEvent.mockRejectedValue(
      new McpError(JsonRpcErrorCode.NotFound, `No event for "${injectionId}"`, {}),
    );

    const ctx = createMockContext({ errors: earthquakeGetEvent.errors });
    const input = earthquakeGetEvent.input.parse({ event_id: injectionId });
    const err = await Promise.resolve(earthquakeGetEvent.handler(input, ctx)).catch(
      (e: unknown) => e,
    );

    // The error message may contain the ID literally — that's correct behavior.
    // Critical: no exception escapes from the handler itself beyond the expected McpError.
    expect(err).toBeDefined();
    expect(typeof (err as { message?: string }).message).toBe('string');
  });

  it('formats event with HTML-like content in title without throwing', () => {
    const xssEvent: EarthquakeEventOutput = {
      ...reviewedEvent,
      title: '<img src=x onerror=alert(1)>',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: adversarial test string — must stay literal
      place: '${__proto__.polluted}',
    };
    // format() must not throw and must not eval the injection
    const blocks = earthquakeGetEvent.format!({ event: xssEvent });
    expect(blocks).toHaveLength(1);
    const html = marked.parse((blocks[0] as { text: string }).text, { async: false });
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain(xssEvent.place);
    expect(html).not.toContain('<img');
  });
});

describe('earthquakeGetEvent — format completeness', () => {
  it('includes event_url line in format output when present', () => {
    const blocks = earthquakeGetEvent.format!({ event: reviewedEvent });
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('USGS page:');
    expect(text).toContain(reviewedEvent.event_url!);
  });

  it('includes detail_url line in format output when present', () => {
    const blocks = earthquakeGetEvent.format!({ event: reviewedEvent });
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('Detail URL:');
  });

  it('renders tsunami=1 as an oceanic-event flag, not a warning', () => {
    const tsunamiEvent = { ...reviewedEvent, tsunami: 1 };
    const blocks = earthquakeGetEvent.format!({ event: tsunamiEvent });
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('Large oceanic event');
    expect(text).toContain('tsunami.gov');
    expect(text).not.toContain('Warning issued');
  });

  it('renders red alert level', () => {
    const redEvent = { ...reviewedEvent, alert: 'red' as const };
    const blocks = earthquakeGetEvent.format!({ event: redEvent });
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('RED');
  });

  it('renders green alert level', () => {
    const greenEvent = { ...reviewedEvent, alert: 'green' as const };
    const blocks = earthquakeGetEvent.format!({ event: greenEvent });
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('GREEN');
  });
});

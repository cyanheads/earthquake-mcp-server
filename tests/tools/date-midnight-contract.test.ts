/**
 * @fileoverview Date bounds through tool contracts, real adapters, and both client surfaces.
 * @module tests/tools/date-midnight-contract.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { earthquakeCountEvents } from '@/mcp-server/tools/definitions/earthquake-count-events.tool.js';
import { earthquakeSearchEvents } from '@/mcp-server/tools/definitions/earthquake-search-events.tool.js';
import * as emsc from '@/services/emsc/emsc-service.js';
import * as usgs from '@/services/usgs/usgs-service.js';
import { emscFixture, fixture } from '../helpers/usgs-fetch-stub.js';

const noticeResult = z.object({ notice: z.string() });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each(['usgs', 'emsc'] as const)('%s date bounds on the wire', (source) => {
  beforeEach(() => {
    vi.spyOn(usgs, 'getUsgsService').mockReturnValue(
      new usgs.UsgsService({} as AppConfig, {} as StorageService, 'https://usgs.test', 5000),
    );
    vi.spyOn(emsc, 'getEmscService').mockReturnValue(
      new emsc.EmscService({} as AppConfig, {} as StorageService, 'https://emsc.test', 5000),
    );
  });

  it.each([earthquakeSearchEvents, earthquakeCountEvents])(
    '$name preserves explicit zero fractions, offsets and an omitted update cutoff',
    async (tool) => {
      const fetchMock = vi.fn(async (_url: string) =>
        Response.json({ type: 'FeatureCollection', features: [], count: 0 }),
      );
      vi.stubGlobal('fetch', fetchMock);
      const end_time = '2026-05-23 04:05:06.000000-0700';
      const result = await runToolContract(tool, { source, end_time });
      expect(result.structuredContent).toMatchObject({
        queryEcho: { start_time: '2026-04-23T11:05:06.000Z', end_time },
      });
      const sent = new URL(String(fetchMock.mock.calls[0]?.[0]));
      expect(sent.searchParams.get('endtime')).toBe(end_time);
      expect(sent.searchParams.has('updatedafter')).toBe(false);
      for (const surface of [result.structuredContent, result.content]) {
        const text = JSON.stringify(surface);
        expect(text).toContain(end_time);
        expect(text).not.toContain('updated_after');
        expect(text).not.toContain('whole second');
      }
    },
  );

  it.each([earthquakeSearchEvents, earthquakeCountEvents])(
    '$name reports precision changes only for explicit USGS bounds and anchors the default',
    async (tool) => {
      const fetchMock = vi.fn(async (_url: string) =>
        Response.json({ type: 'FeatureCollection', features: [], count: 0 }),
      );
      vi.stubGlobal('fetch', fetchMock);
      const end_time = '2026-05-23 04:05:06.123456-0700';
      const result = await runToolContract(tool, { source, end_time });
      const end = source === 'usgs' ? '2026-05-23 04:05:06-0700' : end_time;
      const start = source === 'usgs' ? '2026-04-23T11:05:06.000Z' : '2026-04-23T11:05:06.123456Z';
      expect(result.structuredContent).toMatchObject({
        queryEcho: { start_time: start, end_time: end },
      });
      const sent = new URL(String(fetchMock.mock.calls[0]?.[0]));
      expect(sent.searchParams.get('endtime')).toBe(end);
      expect(sent.searchParams.get('starttime')).toBe(start);
      for (const surface of [result.structuredContent, result.content]) {
        const text = JSON.stringify(surface);
        expect(text).toContain(end_time);
        expect(text).toContain(end);
        expect(text).toContain(start);
        if (source === 'usgs') {
          expect(text).toContain('whole seconds');
          expect(text).toContain('Truncated end_time');
          expect(text).not.toContain('Truncated start_time');
        } else expect(text).not.toContain('Truncated');
      }
    },
  );

  it.each([earthquakeSearchEvents, earthquakeCountEvents])(
    '$name rejects invalid date components and fractional inversions before any fetch',
    async (tool) => {
      const fetchMock = vi.fn(async () =>
        Response.json({ type: 'FeatureCollection', features: [], count: 0 }),
      );
      vi.stubGlobal('fetch', fetchMock);
      for (const field of ['start_time', 'end_time', 'updated_after']) {
        for (const value of [
          '2026-00',
          '2026-13-1',
          '2026-1-0',
          '2026-01-32',
          '2026T25:00',
          '2026-02-30T24:60',
          '2026-12-31T23:59:61Z',
        ]) {
          const result = await runToolContract(tool, { source, [field]: value });
          expect(result.isError).toBe(true);
          for (const surface of [result.structuredContent, result.content]) {
            const text = JSON.stringify(surface);
            expect(text).toContain('invalid_date');
            expect(text).toContain(field);
            expect(text).toContain(value);
            expect(text).toContain('Use month');
          }
        }
      }
      const inverted = await runToolContract(tool, {
        source,
        start_time: '2026-02-30T24:30:60.4811Z',
        end_time: '2026-03-03T00:31:00.4810Z',
      });
      for (const surface of [inverted.structuredContent, inverted.content]) {
        expect(JSON.stringify(surface)).toContain('invalid_range');
      }
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each([earthquakeSearchEvents, earthquakeCountEvents])(
    '$name rolls second 60 and applies an independent update cutoff to every request',
    async (tool) => {
      const fetchMock = vi.fn(async (url: string) => {
        if (new URL(url).pathname.endsWith('/count')) return Response.json({ count: 2 });
        if (new URL(url).pathname.endsWith('/testimonies-ws/api/search'))
          return new Response(null, { status: 204 });
        return new Response(
          source === 'usgs'
            ? fixture('us7000ttxz.search.json')
            : emscFixture('20190706_0000043.search.json'),
        );
      });
      vi.stubGlobal('fetch', fetchMock);
      const result = await runToolContract(tool, {
        source,
        start_time: '2026-02-30T24:30:60',
        end_time: '2026-12-31T23:59:60Z',
        updated_after: '2027-2-30T00:00:00.000001Z',
        ...(tool === earthquakeSearchEvents ? { limit: 1 } : {}),
      });
      const updated = source === 'usgs' ? '2027-03-02T00:00:00Z' : '2027-03-02T00:00:00.000001Z';
      expect(result.structuredContent).toMatchObject({
        queryEcho: {
          start_time: '2026-03-03T00:31:00',
          end_time: '2027-01-01T00:00:00Z',
          updated_after: updated,
        },
        ...(tool === earthquakeSearchEvents ? { totalCount: 2, nextOffset: 2 } : { count: 2 }),
      });
      expect(result.structuredContent).not.toHaveProperty('ignoredFilters');
      for (const surface of [result.structuredContent, result.content]) {
        const text = JSON.stringify(surface);
        for (const token of [
          'Rolled start_time',
          'Rolled end_time',
          'Rolled updated_after',
          '2026-03-03T00:31:00',
          '2027-01-01T00:00:00Z',
          updated,
        ])
          expect(text).toContain(token);
        if (source === 'usgs') expect(text).toContain('Truncated updated_after');
        else expect(text).not.toContain('Truncated');
      }
      const requests = fetchMock.mock.calls.map(([url]) => new URL(url));
      const urls = requests.filter((url) => url.pathname.startsWith('/fdsnws/'));
      expect(requests.length - urls.length).toBe(
        source === 'emsc' && tool === earthquakeSearchEvents ? 1 : 0,
      );
      expect(urls.map((url) => url.pathname.split('/').pop())).toEqual(
        tool === earthquakeSearchEvents ? ['query', 'count'] : ['count'],
      );
      for (const url of urls) {
        expect(url.searchParams.get('updatedafter')).toBe(updated);
        expect(url.searchParams.get('starttime')).toBe('2026-03-03T00:31:00');
        expect(url.searchParams.get('endtime')).toBe('2027-01-01T00:00:00Z');
      }
    },
  );

  it.each([earthquakeSearchEvents, earthquakeCountEvents])(
    '$name sends and echoes explicit midnight through the real adapter',
    async (tool) => {
      const fetchMock = vi
        .fn()
        .mockImplementation(
          async (url: string) =>
            new Response(
              JSON.stringify(
                new URL(url).pathname.endsWith('/count')
                  ? { count: 0 }
                  : { type: 'FeatureCollection', features: [] },
              ),
              { headers: { 'Content-Type': 'application/json' } },
            ),
        );
      vi.stubGlobal('fetch', fetchMock);
      const result = await runToolContract(tool, {
        source,
        start_time: '2026-10-9',
        end_time: '2026-10-10',
      });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({
        count: 0,
        queryEcho: {
          start_time: '2026-10-09T00:00:00',
          end_time: '2026-10-10T00:00:00',
        },
      });
      const text = JSON.stringify(result.content);
      expect(text).toContain('start_time=2026-10-09T00:00:00');
      expect(text).toContain('end_time=2026-10-10T00:00:00');
      expect(fetchMock).toHaveBeenCalledOnce();
      const sent = new URL(String(fetchMock.mock.calls[0]?.[0]));
      expect(sent.hostname).toBe(`${source}.test`);
      expect(sent.searchParams.get('starttime')).toBe('2026-10-09T00:00:00');
      expect(sent.searchParams.get('endtime')).toBe('2026-10-10T00:00:00');
    },
  );

  it.each([earthquakeSearchEvents, earthquakeCountEvents])(
    '$name rolls both bounds and reports exact forwarded dates on both surfaces',
    async (tool) => {
      const fetchMock = vi.fn(async (url: string) =>
        Response.json(
          new URL(url).pathname.endsWith('/count')
            ? { count: 0 }
            : { type: 'FeatureCollection', features: [] },
        ),
      );
      vi.stubGlobal('fetch', fetchMock);
      const result = await runToolContract(tool, {
        source,
        start_time: '2026-2-30 24:30:00.1234-0200',
        end_time: '2026-04-31',
      });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({
        count: 0,
        queryEcho: {
          start_time:
            source === 'usgs' ? '2026-03-03 00:30:00-0200' : '2026-03-03 00:30:00.1234-0200',
          end_time: '2026-05-01T00:00:00',
        },
      });
      const { notice } = noticeResult.parse(result.structuredContent);
      for (const surface of [notice, JSON.stringify(result.content)]) {
        expect(surface).toContain('2026-2-30 24:30:00');
        expect(surface).toContain('2026-03-03 00:30:00');
        expect(surface).toContain('2026-04-31');
        expect(surface).toContain('2026-05-01T00:00:00');
        if (tool === earthquakeSearchEvents) expect(surface).toContain('No events matched');
      }
      expect(fetchMock).toHaveBeenCalledOnce();
      const sent = new URL(String(fetchMock.mock.calls[0]?.[0]));
      expect(sent.hostname).toBe(`${source}.test`);
      expect(sent.searchParams.get('starttime')).toBe(
        source === 'usgs' ? '2026-03-03 00:30:00-0200' : '2026-03-03 00:30:00.1234-0200',
      );
      expect(sent.searchParams.get('endtime')).toBe('2026-05-01T00:00:00');
    },
  );

  it.each([earthquakeSearchEvents, earthquakeCountEvents])(
    '$name rejects bounds made inverted by rollover, before network access',
    async (tool) => {
      const fetchMock = vi.fn(async () =>
        Response.json({ type: 'FeatureCollection', features: [], count: 0 }),
      );
      vi.stubGlobal('fetch', fetchMock);
      const result = await runToolContract(tool, {
        source,
        start_time: '2026-02-30',
        end_time: '2026-03-01',
      });
      expect(result.isError).toBe(true);
      for (const surface of [result.structuredContent, result.content]) {
        const serialized = JSON.stringify(surface);
        expect(serialized).toContain('invalid_range');
        expect(serialized).toContain('2026-02-30');
        expect(serialized).toContain('2026-03-01');
        expect(serialized).toContain('Swap or correct the named bounds');
      }
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each([earthquakeSearchEvents, earthquakeCountEvents])(
    '$name forwards a date that cannot be rolled and retains upstream recovery',
    async (tool) => {
      const fetchMock = vi.fn(async (_url: string) =>
        source === 'usgs'
          ? new Response('Error 400: Bad Request\n\nBad starttime value.\n\nUsage:', {
              status: 400,
            })
          : Response.json(
              { detail: 'Error 400: Request was not properly specified: bad starttime' },
              { status: 400 },
            ),
      );
      vi.stubGlobal('fetch', fetchMock);
      const start_time = '2026-02-28T12:00:00+25:00';
      const result = await runToolContract(tool, { source, start_time });
      expect(result.isError).toBe(true);
      for (const surface of [result.structuredContent, result.content]) {
        const serialized = JSON.stringify(surface);
        expect(serialized).toContain('upstream_rejected');
        expect(serialized).toContain('Correct that parameter and call again.');
      }
      expect(fetchMock).toHaveBeenCalledOnce();
      const sent = new URL(String(fetchMock.mock.calls[0]?.[0]));
      expect(sent.searchParams.get('starttime')).toBe(start_time);
    },
  );

  it.each([earthquakeSearchEvents, earthquakeCountEvents])(
    '$name rejects whitespace and ambiguous dates before network access on both surfaces',
    async (tool) => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      for (const value of ['   ', '03/05/2020']) {
        const result = await runToolContract(tool, { source, end_time: value });
        expect(result.isError).toBe(true);
        expect(JSON.stringify(result.structuredContent)).toContain('ISO 8601');
        expect(JSON.stringify(result.content)).toContain('ISO 8601');
      }
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

describe('rollover notice composition', () => {
  beforeEach(() => {
    vi.spyOn(usgs, 'getUsgsService').mockReturnValue(
      new usgs.UsgsService({} as AppConfig, {} as StorageService, 'https://usgs.test', 5000),
    );
  });

  it('keeps the rollover and vocabulary notices through a full search page and its count', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const path = new URL(url).pathname;
      if (path.endsWith('/count')) return Response.json({ count: 3 });
      if (path.endsWith('/application.json')) return new Response(fixture('application.json'));
      return new Response(fixture('us7000ttxz.search.json'));
    });
    vi.stubGlobal('fetch', fetchMock);
    const input = {
      end_time: '2026-02-30',
      updated_after: '2026-3-8T00:00:00.12Z',
      event_type: 'earthquake,unlisted',
    };
    const first = await runToolContract(earthquakeSearchEvents, { ...input, limit: 1 });
    expect(first.structuredContent).toMatchObject({ count: 1, totalCount: 3, nextOffset: 2 });
    const { notice } = noticeResult.parse(first.structuredContent);
    for (const surface of [notice, JSON.stringify(first.content)]) {
      expect(surface).toContain('Rolled');
      expect(surface).toContain('unlisted');
      expect(surface).toContain('offset=2');
      expect(surface).toContain('2026-3-8T00:00:00.12Z');
      expect(surface).toContain('Truncated updated_after');
    }
    const continued = await runToolContract(earthquakeSearchEvents, {
      ...input,
      limit: 1,
      offset: 2,
    });
    expect(continued.structuredContent).toMatchObject({ nextOffset: 3 });
    const { notice: continuedNotice } = noticeResult.parse(continued.structuredContent);
    expect(continuedNotice).toContain('Rolled');
    expect(continuedNotice).toContain('offset=3');
    const calls = fetchMock.mock.calls.map(([url]) => new URL(url));
    const fdsnCalls = calls.filter((url) => !url.pathname.endsWith('/application.json'));
    expect(fdsnCalls.map((url) => url.pathname.split('/').pop())).toEqual([
      'query',
      'count',
      'query',
      'count',
    ]);
    for (const url of fdsnCalls) {
      expect(url.searchParams.get('starttime')).toBe('2026-01-31T00:00:00.000Z');
      expect(url.searchParams.get('endtime')).toBe('2026-03-02T00:00:00');
      expect(url.searchParams.get('updatedafter')).toBe('2026-03-08T00:00:00Z');
    }
  });

  it('keeps limit clamping and an offset-past-end notice together', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ type: 'FeatureCollection', features: [] })),
    );
    const result = await runToolContract(earthquakeSearchEvents, {
      start_time: '2026-02-30',
      end_time: '2026-05-05',
      updated_after: '2026-03-03T12:00:00.001Z',
      limit: 1001,
      offset: 10,
    });
    expect(result.structuredContent).toMatchObject({ count: 0, queryEcho: { limit: 1000 } });
    expect(result.structuredContent).not.toHaveProperty('totalCount');
    const { notice } = noticeResult.parse(result.structuredContent);
    for (const surface of [notice, JSON.stringify(result.content)]) {
      expect(surface).toContain('Rolled');
      expect(surface).toContain('applied limit 1000');
      expect(surface).toContain('Truncated updated_after');
      expect(surface).toContain('No events at offset 10');
    }
  });

  it('keeps rollover and vocabulary notices on a count over the upstream cap', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        new URL(url).pathname.endsWith('/application.json')
          ? new Response(fixture('application.json'))
          : Response.json({ count: 20001, maxAllowed: 20000 }),
      ),
    );
    const result = await runToolContract(earthquakeCountEvents, {
      start_time: '2026-02-30',
      end_time: '2026-05-05',
      updated_after: '2026-03-03T12:00:00.001Z',
      event_type: 'earthquake,unlisted',
    });
    expect(result.structuredContent).toMatchObject({ count: 20001, exceeds_limit: true });
    const { notice } = noticeResult.parse(result.structuredContent);
    for (const surface of [notice, JSON.stringify(result.content)]) {
      expect(surface).toContain('Truncated updated_after');
      expect(surface).toContain('Rolled');
      expect(surface).toContain('unlisted');
    }
  });
});

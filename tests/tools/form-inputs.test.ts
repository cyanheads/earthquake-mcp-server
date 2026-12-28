/**
 * @fileoverview Optional form values pass through argument repair before the handler.
 * @module tests/tools/form-inputs.test
 */

import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { earthquakeCountEvents } from '@/mcp-server/tools/definitions/earthquake-count-events.tool.js';
import { earthquakeGetEvent } from '@/mcp-server/tools/definitions/earthquake-get-event.tool.js';
import { earthquakeGetFeed } from '@/mcp-server/tools/definitions/earthquake-get-feed.tool.js';
import { earthquakeSearchEvents } from '@/mcp-server/tools/definitions/earthquake-search-events.tool.js';
import { initUsgsService } from '@/services/usgs/usgs-service.js';
import { fixture } from '../helpers/usgs-fetch-stub.js';

const filters = ['start_time', 'end_time', 'updated_after', 'alert_level', 'event_type', 'source'];

describe('optional form inputs', () => {
  beforeEach(() => {
    initUsgsService({} as AppConfig, {} as StorageService, 'https://earthquake.usgs.gov', 5000);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-04-02T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  for (const [tool, fields] of [
    [earthquakeCountEvents, [...filters, 'interval']],
    [earthquakeSearchEvents, [...filters, 'order_by']],
    [earthquakeGetFeed, ['magnitude_tier', 'time_window']],
    [earthquakeGetEvent, ['forecast_version', 'pager_version']],
  ] as const) {
    it.each([...fields, 'combined'])(`${tool.name} reads blank %s as omitted`, async (key) => {
      const urls: string[] = [];
      vi.stubGlobal('fetch', async (url: string) => {
        urls.push(String(url));
        if (tool === earthquakeGetEvent) return new Response(fixture('us6000t7zp.detail.json'));
        return Response.json({
          type: 'FeatureCollection',
          features: [],
          metadata: { generated: 1775131200000, count: 0 },
          count: 0,
          maxAllowed: 20000,
        });
      });
      const input: Record<string, string> =
        tool === earthquakeGetEvent ? { event_id: 'us6000t7zp' } : {};
      const omitted = await runToolContract(tool, input);
      expect(omitted.isError).not.toBe(true);
      expect(urls).toHaveLength(1);
      if (tool === earthquakeSearchEvents || tool === earthquakeCountEvents) {
        expect(omitted.structuredContent).toMatchObject({
          queryEcho: { source: 'usgs', start_time: '2026-03-03T12:00:00.000Z' },
        });
        expect(urls[0]).not.toMatch(/updatedafter=|eventtype=/);
      } else if (tool === earthquakeGetFeed) {
        expect(urls[0]).toContain('/2.5_day.geojson');
      } else {
        expect(omitted.structuredContent).toMatchObject({ event: { id: 'us6000t7zp' } });
      }
      const blanks = Object.fromEntries((key === 'combined' ? fields : [key]).map((k) => [k, '']));
      const submitted = await runToolContract(tool, { ...input, ...blanks });
      expect(submitted.isError).not.toBe(true);
      expect(submitted.structuredContent).toEqual(omitted.structuredContent);
      expect(submitted.content).toEqual(omitted.content);
      expect(urls).toEqual([urls[0], urls[0]]);
    });
  }
});

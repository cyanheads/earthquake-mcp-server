/**
 * @fileoverview Pins the upstream-timeout path end to end: what the framework's
 * `fetchWithTimeout` actually throws when a request exceeds its deadline, and that
 * each tool remaps it onto a declared error contract carrying a recovery hint.
 *
 * The two halves are load-bearing together. The framework classifies a timeout as
 * `Timeout` (-32004), not `ServiceUnavailable` (-32000), so a guard that matches only
 * `ServiceUnavailable` lets a timeout bypass the contract and reach the caller with no
 * recovery hint. The grounding test below asserts the framework's classification
 * directly, so a future framework change that moves it fails here rather than silently
 * routing timeouts around every contract.
 *
 * @module tests/tools/timeout-contract.test
 */

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import {
  createInMemoryStorage,
  createMockContext,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { fetchWithTimeout, requestContextService } from '@cyanheads/mcp-ts-core/utils';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { earthquakeEventResource } from '@/mcp-server/resources/definitions/earthquake-event.resource.js';
import { earthquakeCountEvents } from '@/mcp-server/tools/definitions/earthquake-count-events.tool.js';
import { earthquakeGetEvent } from '@/mcp-server/tools/definitions/earthquake-get-event.tool.js';
import { earthquakeGetFeed } from '@/mcp-server/tools/definitions/earthquake-get-feed.tool.js';
import { earthquakeSearchEvents } from '@/mcp-server/tools/definitions/earthquake-search-events.tool.js';
import { initEmscService } from '@/services/emsc/emsc-service.js';
import { CALL_DEADLINE_MS } from '@/services/upstream-call.js';
import * as usgsModule from '@/services/usgs/usgs-service.js';
import { delayedResponse, hang } from '../helpers/usgs-fetch-stub.js';

/** What `fetchWithTimeout` raises on a deadline overrun, as the services see it. */
const upstreamTimeout = () =>
  new McpError(JsonRpcErrorCode.Timeout, 'fetch GET https://earthquake.usgs.gov timed out.', {
    errorSource: 'FetchTimeout',
  });

/** Recovery text the contract declares for a reason — the hint callers must receive. */
const contractRecovery = (
  errors: readonly { reason: string; recovery: string }[] | undefined,
  reason: string,
) => errors?.find((e: { reason: string }) => e.reason === reason)?.recovery;

describe('fetchWithTimeout — framework timeout classification', () => {
  let server: Server;
  let url: string;

  beforeAll(async () => {
    // Accepts the connection and never answers, so only the deadline ends the request.
    server = createServer(() => {});
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    url = `http://127.0.0.1:${port}/`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  });

  it('classifies a request timeout as Timeout (-32004), not ServiceUnavailable', async () => {
    const reqCtx = requestContextService.createRequestContext({ operation: 'timeoutContractTest' });

    const err = await fetchWithTimeout(url, 50, reqCtx).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(McpError);
    expect((err as McpError).code).toBe(JsonRpcErrorCode.Timeout);
    expect((err as McpError).code).not.toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect((err as McpError).data).toMatchObject({ errorSource: 'FetchTimeout' });
  });
});

describe('tool contracts — an upstream timeout lands on a declared reason', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('earthquake_search_events maps a timeout to source_timeout with the contract hint', async () => {
    vi.spyOn(usgsModule, 'getUsgsService').mockReturnValue({
      searchEvents: vi.fn().mockRejectedValue(upstreamTimeout()),
    } as unknown as usgsModule.UsgsService);

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ min_magnitude: 5.0 });

    await expect(earthquakeSearchEvents.handler(input, ctx)).rejects.toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      data: {
        reason: 'source_timeout',
        recovery: { hint: contractRecovery(earthquakeSearchEvents.errors, 'source_timeout') },
      },
    });
  });

  it('earthquake_count_events maps a timeout to source_timeout with the contract hint', async () => {
    vi.spyOn(usgsModule, 'getUsgsService').mockReturnValue({
      countEvents: vi.fn().mockRejectedValue(upstreamTimeout()),
    } as unknown as usgsModule.UsgsService);

    const ctx = createMockContext({ errors: earthquakeCountEvents.errors });
    const input = earthquakeCountEvents.input.parse({ min_magnitude: 5.0 });

    await expect(earthquakeCountEvents.handler(input, ctx)).rejects.toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      data: {
        reason: 'source_timeout',
        recovery: { hint: contractRecovery(earthquakeCountEvents.errors, 'source_timeout') },
      },
    });
  });

  it('earthquake_get_feed maps a timeout to feed_timeout with the contract hint', async () => {
    vi.spyOn(usgsModule, 'getUsgsService').mockReturnValue({
      getFeed: vi.fn().mockRejectedValue(upstreamTimeout()),
    } as unknown as usgsModule.UsgsService);

    const ctx = createMockContext({ errors: earthquakeGetFeed.errors });
    const input = earthquakeGetFeed.input.parse({});

    await expect(earthquakeGetFeed.handler(input, ctx)).rejects.toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      data: {
        reason: 'feed_timeout',
        recovery: { hint: contractRecovery(earthquakeGetFeed.errors, 'feed_timeout') },
      },
    });
  });

  it('keeps a timeout distinct from the *_unavailable reason', async () => {
    vi.spyOn(usgsModule, 'getUsgsService').mockReturnValue({
      searchEvents: vi.fn().mockRejectedValue(upstreamTimeout()),
    } as unknown as usgsModule.UsgsService);

    const ctx = createMockContext({ errors: earthquakeSearchEvents.errors });
    const input = earthquakeSearchEvents.input.parse({ min_magnitude: 5.0 });

    await expect(earthquakeSearchEvents.handler(input, ctx)).rejects.not.toMatchObject({
      data: { reason: 'source_unavailable' },
    });
  });

  it('earthquake_get_event maps a timeout to source_timeout with the contract hint', async () => {
    vi.spyOn(usgsModule, 'getUsgsService').mockReturnValue({
      getEvent: vi.fn().mockRejectedValue(upstreamTimeout()),
    } as unknown as usgsModule.UsgsService);

    const ctx = createMockContext({ errors: earthquakeGetEvent.errors });
    const input = earthquakeGetEvent.input.parse({ event_id: 'us6000sznj' });

    await expect(earthquakeGetEvent.handler(input, ctx)).rejects.toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      data: {
        reason: 'source_timeout',
        recovery: { hint: contractRecovery(earthquakeGetEvent.errors, 'source_timeout') },
      },
    });
  });

  it('earthquake-event resource maps a timeout to source_timeout with the contract hint', async () => {
    vi.spyOn(usgsModule, 'getUsgsService').mockReturnValue({
      getEvent: vi.fn().mockRejectedValue(upstreamTimeout()),
    } as unknown as usgsModule.UsgsService);

    const ctx = createMockContext({ errors: earthquakeEventResource.errors });
    const params = earthquakeEventResource.params!.parse({ event_id: 'us6000sznj' });

    await expect(earthquakeEventResource.handler(params, ctx)).rejects.toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      data: {
        reason: 'source_timeout',
        recovery: { hint: contractRecovery(earthquakeEventResource.errors, 'source_timeout') },
      },
    });
  });

  it('every definition that reaches an upstream declares a timeout reason', () => {
    // A tool or resource with no timeout reason lets the framework's Timeout code
    // bubble with no recovery hint — the gap issue #28 closed on the event lookup.
    const declared = [
      earthquakeSearchEvents.errors,
      earthquakeCountEvents.errors,
      earthquakeGetFeed.errors,
      earthquakeGetEvent.errors,
      earthquakeEventResource.errors,
    ];
    for (const errors of declared) {
      expect(errors?.some((e) => e.code === JsonRpcErrorCode.Timeout)).toBe(true);
      expect(errors?.some((e) => e.code === JsonRpcErrorCode.ServiceUnavailable)).toBe(true);
    }
  });
});

describe('earthquake_count_events — a hung upstream with a long per-attempt timeout (issue #59)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    // REQUEST_TIMEOUT_MS=30000: four attempts would outlast a 60 s client timeout.
    usgsModule.initUsgsService(
      {} as AppConfig,
      createInMemoryStorage(),
      'https://usgs.test',
      30_000,
    );
    initEmscService({} as AppConfig, createInMemoryStorage(), 'https://emsc.test', 30_000);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each(['usgs', 'emsc'] as const)(
    '%s fails as source_timeout within the 50 s call deadline',
    async (source) => {
      vi.useFakeTimers();
      const started = Date.now();
      vi.stubGlobal('fetch', vi.fn(hang));

      const pending = runToolContract(earthquakeCountEvents, { source, min_magnitude: 5 });
      await vi.runAllTimersAsync();
      const result = await pending;

      expect(Date.now() - started).toBeLessThanOrEqual(CALL_DEADLINE_MS);
      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.Timeout,
          message: `${source === 'usgs' ? 'Usgs' : 'Emsc'}Service.countEvents exceeded its 50000ms retry deadline after 2 attempts.`,
          data: {
            reason: 'source_timeout',
            recovery: { hint: contractRecovery(earthquakeCountEvents.errors, 'source_timeout') },
          },
        },
      });
    },
  );
});

describe('timeout-expanding retries through tool contracts (issue #79)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    usgsModule.initUsgsService(
      {} as AppConfig,
      createInMemoryStorage(),
      'https://usgs.test',
      10_000,
    );
    initEmscService({} as AppConfig, createInMemoryStorage(), 'https://emsc.test', 10_000);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each(['usgs', 'emsc'] as const)(
    '%s search succeeds on expanded attempt 2 and degrades follow-up count to countUnavailable on both surfaces',
    async (source) => {
      vi.useFakeTimers();
      const started = Date.now();
      let queryCalls = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn((input: string | URL | Request, init?: RequestInit) => {
          const url = new URL(input instanceof Request ? input.url : String(input));
          if (url.pathname.endsWith('/count')) return hang(url, init);
          queryCalls += 1;
          if (queryCalls === 1) return hang(url, init);
          return delayedResponse(
            35_000,
            () => {
              const features =
                source === 'usgs'
                  ? [
                      {
                        type: 'Feature',
                        id: 'official19600522191120_30',
                        geometry: { type: 'Point', coordinates: [-73.407, -38.143, 25] },
                        properties: {
                          mag: 9.5,
                          magType: 'mw',
                          place: '1960 Great Chilean Earthquake',
                          time: -303281320000,
                          updated: 1700000000000,
                          status: 'reviewed',
                          tsunami: 1,
                          title: 'M 9.5 - 1960 Great Chilean Earthquake',
                        },
                      },
                    ]
                  : [
                      {
                        type: 'Feature',
                        id: '20260601_0000001',
                        geometry: { type: 'Point', coordinates: [28.2, 38.4, 10] },
                        properties: {
                          unid: '20260601_0000001',
                          mag: 6.5,
                          magtype: 'mw',
                          flynn_region: 'WESTERN TURKEY',
                          time: '2026-06-01T00:00:00.000Z',
                          lastupdate: '2026-06-01T00:10:00.000Z',
                        },
                      },
                    ];
              return Response.json({ type: 'FeatureCollection', features });
            },
            init,
          );
        }),
      );

      const pending = runToolContract(earthquakeSearchEvents, {
        source,
        start_time: '1900-01-01',
        end_time: '2026-01-01',
        min_magnitude: 4,
        order_by: 'magnitude',
        limit: 1,
      });
      await vi.runAllTimersAsync();
      const result = await pending;

      expect(Date.now() - started).toBeLessThanOrEqual(CALL_DEADLINE_MS);
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({
        count: 1,
        source,
        countUnavailable: true,
        truncated: true,
        nextOffset: 2,
      });
      const text = JSON.stringify(result.content);
      expect(text).toContain(
        source === 'usgs' ? '1960 Great Chilean Earthquake' : 'WESTERN TURKEY',
      );
      expect(text).toContain('Total match count unavailable');
    },
  );

  it.each([
    {
      label: 'earthquake_search_events (usgs)',
      run: () => runToolContract(earthquakeSearchEvents, { source: 'usgs', min_magnitude: 5 }),
      reason: 'source_timeout',
      op: 'UsgsService.searchEvents',
      errors: earthquakeSearchEvents.errors,
    },
    {
      label: 'earthquake_search_events (emsc)',
      run: () => runToolContract(earthquakeSearchEvents, { source: 'emsc', min_magnitude: 5 }),
      reason: 'source_timeout',
      op: 'EmscService.searchEvents',
      errors: earthquakeSearchEvents.errors,
    },
    {
      label: 'earthquake_get_feed',
      run: () => runToolContract(earthquakeGetFeed, { magnitude_tier: 'all', time_window: 'day' }),
      reason: 'feed_timeout',
      op: 'UsgsService.getFeed',
      errors: earthquakeGetFeed.errors,
    },
  ])(
    '$label finishes a hung upstream in 2 attempts at 50 s under default 10 s timeout',
    async ({ run, reason, op, errors }) => {
      vi.useFakeTimers();
      const started = Date.now();
      const fetchSpy = vi.fn(hang);
      vi.stubGlobal('fetch', fetchSpy);

      const pending = run();
      await vi.runAllTimersAsync();
      const result = await pending;

      expect(Date.now() - started).toBeLessThanOrEqual(CALL_DEADLINE_MS);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.Timeout,
          message: `${op} exceeded its 50000ms retry deadline after 2 attempts.`,
          data: {
            reason,
            recovery: { hint: contractRecovery(errors, reason) },
          },
        },
      });
      const text = result.content.map((block) => ('text' in block ? block.text : '')).join('\n');
      expect(text).toContain(contractRecovery(errors, reason));
    },
  );

  it('earthquake_count_events expires in 1 attempt when REQUEST_TIMEOUT_MS >= CALL_DEADLINE_MS', async () => {
    usgsModule.initUsgsService(
      {} as AppConfig,
      createInMemoryStorage(),
      'https://usgs.test',
      60_000,
    );
    vi.useFakeTimers();
    const started = Date.now();
    const fetchSpy = vi.fn(hang);
    vi.stubGlobal('fetch', fetchSpy);

    const pending = runToolContract(earthquakeCountEvents, { source: 'usgs', min_magnitude: 5 });
    await vi.runAllTimersAsync();
    const result = await pending;

    expect(Date.now() - started).toBeLessThanOrEqual(CALL_DEADLINE_MS);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.Timeout,
        message: 'UsgsService.countEvents exceeded its 50000ms retry deadline after 1 attempt.',
        data: {
          reason: 'source_timeout',
          recovery: { hint: contractRecovery(earthquakeCountEvents.errors, 'source_timeout') },
        },
      },
    });
  });
});

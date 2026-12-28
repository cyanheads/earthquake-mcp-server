#!/usr/bin/env node
/**
 * @fileoverview earthquake-mcp-server MCP server entry point.
 * @module index
 */

import { createApp } from '@cyanheads/mcp-ts-core';
import { getServerConfig } from './config/server-config.js';
import { earthquakeEventResource } from './mcp-server/resources/definitions/earthquake-event.resource.js';
import {
  earthquakeFeedPageResource,
  earthquakeFeedResource,
} from './mcp-server/resources/definitions/earthquake-feed.resource.js';
import { earthquakeCountEvents } from './mcp-server/tools/definitions/earthquake-count-events.tool.js';
import { earthquakeGetEvent } from './mcp-server/tools/definitions/earthquake-get-event.tool.js';
import { earthquakeGetFeed } from './mcp-server/tools/definitions/earthquake-get-feed.tool.js';
import { earthquakeSearchEvents } from './mcp-server/tools/definitions/earthquake-search-events.tool.js';
import { initEmscService } from './services/emsc/emsc-service.js';
import { initUsgsService } from './services/usgs/usgs-service.js';

const SERVER_TITLE = 'earthquake-mcp-server';

await createApp({
  name: 'earthquake-mcp-server',
  title: SERVER_TITLE,
  /**
   * No handler calls ctx.requestInput. MCP_SESSION_MODE overrides this default;
   * explicitly choosing auto uses the framework's stateful resolution.
   */
  sessionMode: 'stateless',
  instructions:
    'Query keyless USGS ComCat and independent global EMSC SeismicPortal data. earthquake_get_feed covers USGS current activity. Size historical or filtered earthquake_search_events queries with earthquake_count_events or group counts by UTC day, month or year with interval. Search returns limit events per page (at most 1,000). Continue with nextOffset, including beyond 20,000 matches. earthquake_get_event takes a USGS ID (us6000sznj), USGS event page URL or EMSC unid (20190706_0000043). USGS events add PAGER, DYFI, ShakeMap, ground failure, sequence and other products. USGS include groups are origins, magnitudes, moment_tensors, arrivals, aftershock_forecast with forecast_version latest/first/all, pager with pager_version latest/first/all, dyfi_places, summary, city_shaking and shake_alert. EMSC-CSEM supplies separate emsc_felt_reports and opt-in moment_tensors. EMSC search lists unsupported filters in ignoredFilters.',
  tools: [earthquakeGetFeed, earthquakeSearchEvents, earthquakeGetEvent, earthquakeCountEvents],
  resources: [earthquakeFeedResource, earthquakeFeedPageResource, earthquakeEventResource],
  prompts: [],
  skills: 'skills',
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
  landing: {
    // Public catalog server — serve full inventory to unauthenticated callers
    // regardless of MCP_AUTH_MODE setting (0.9.13: requireAuth defaults to true for jwt/oauth)
    requireAuth: false,
  },
  // 2026-07-28 cache hints. The inventory surfaces are fixed at build time — no
  // definition declares an auth scope, so every caller sees the same list and it
  // cannot change without a redeploy, which is what makes a long public TTL correct.
  // `resources/read` is deliberately absent: it stays on the SDK's conservative
  // default and each resource opts in through its own `cacheHint`.
  cacheHints: {
    'tools/list': { ttlMs: 3_600_000, cacheScope: 'public' },
    'resources/list': { ttlMs: 3_600_000, cacheScope: 'public' },
    'resources/templates/list': { ttlMs: 3_600_000, cacheScope: 'public' },
    'server/discover': { ttlMs: 3_600_000, cacheScope: 'public' },
  },
  setup(core) {
    const config = getServerConfig();
    initUsgsService(core.config, core.storage, config.usgsBaseUrl, config.requestTimeoutMs);
    initEmscService(core.config, core.storage, config.emscBaseUrl, config.requestTimeoutMs);
  },
});

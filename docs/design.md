# earthquake-mcp-server — Design

## MCP Surface

### Tools

| Name | Description | Key Inputs | Annotations |
|:-----|:------------|:-----------|:------------|
| `earthquake_get_feed` | Read a cached USGS feed. | `magnitude_tier`, `time_window`, `limit`, `cursor` | `readOnlyHint: true`, `openWorldHint: true` |
| `earthquake_search_events` | Filter either catalog by time, magnitude, depth and location. USGS supports impact filters. EMSC supplies separate felt-report counts. | `start_time`, `end_time`, `updated_after`, `min_magnitude`, `latitude`+`longitude`+`radius_km`, `source`, `limit`, `order_by` | `readOnlyHint: true`, `openWorldHint: true` |
| `earthquake_get_event` | Read one event by USGS ID, USGS event page URL or EMSC unid. Both catalogs provide felt reports and opt-in moment tensors. USGS adds sequence bounds, historical links, observed impacts and optional products including PAGER cities and ShakeAlert. | `event_id`, `include`, `forecast_version`, `pager_version` | `readOnlyHint: true`, `openWorldHint: true` |
| `earthquake_count_events` | Count matches, optionally by UTC calendar day, month or year. | Search filters without `limit`, `offset` or `order_by`, plus `interval` | `readOnlyHint: true`, `openWorldHint: true` |

For these read-only tools, mcp-ts-core 0.13.29 treats exact `""` on an optional string that disallows blanks as omission before validation. Defaults and selector requirements still apply. The published validators stay strict. Blank required `event_id` and malformed nonblank inputs still fail. Whitespace-only behavior depends on the field.

### Resources

| URI Template | Description | Pagination |
|:-------------|:------------|:-----------|
| `earthquake://feed/{magnitude_tier}/{time_window}` | First page (100 events) of a USGS real-time feed. | `next_uri` |
| `earthquake://feed/{magnitude_tier}/{time_window}/page/{cursor}` | Continue a retained feed generation. | Read `next_uri` verbatim |
| `earthquake://event/{event_id}` | Default event lookup with USGS `detail` or available EMSC felt reports. Percent-encode USGS event page URLs. Only the tool accepts `include`. | No |

### Prompts

None — this is a data-access server; no recurring interaction templates warrant prompt definitions.

---

## Overview

The server reads USGS ComCat and [EMSC-CSEM](https://www.seismicportal.eu/terms.html) SeismicPortal data without API keys. Use USGS feeds for current global activity and either catalog’s FDSN API for historical searches, counts and individual events.

Target users: journalists checking recent activity, researchers analyzing seismic patterns, disaster preparedness agents, and anyone asking "was there just an earthquake near X?"

---

## Requirements

- Read-only. No write operations.
- No API keys required. Both USGS and EMSC APIs are public and auth-free.
- USGS source: `https://earthquake.usgs.gov/fdsnws/event/1/` (FDSN query) and `https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/` (pre-computed feeds)
- EMSC uses `https://www.seismicportal.eu/fdsnws/event/1/` for the independent global catalog, `/testimonies-ws/api/search` for felt-report counts and `/mtws/api/search` for moment tensors.
- USGS feeds are the recommended path for current-state queries (better performance and availability). The FDSN query API supports up to 20,000 results per request.
- EMSC only supports `maxradius` in degrees, not `maxradiuskm`. Server converts km → degrees (1° ≈ 111.2 km) when routing to EMSC.
- `earthquake_get_event` routes EMSC unids (`20190706_0000043`) to SeismicPortal and network IDs (`hv74966427`, `us6000sznj`) to USGS. `detail` is USGS-only. `moment_tensors` is available from both catalogs.
- USGS `time` and `updated` fields are epoch-millisecond integers in the raw API — the service layer must convert to ISO 8601 strings before returning to callers.
- EMSC counts (`/count`) return only `{"count": N}` — no `maxAllowed` field. The server derives `exceeds_limit` by comparing against the known 20,000 cap.
- Rate limits: generous on both services; no explicit published limits observed. Space requests reasonably.

---

## Services

| Service | Wraps | Used By |
|:--------|:------|:--------|
| `UsgsService` | USGS FDSN event API, real-time GeoJSON feeds, and event product files | `earthquake_get_feed`, `earthquake_search_events` (USGS), `earthquake_get_event` (USGS IDs), `earthquake_count_events` (USGS) |
| `EmscService` | EMSC FDSN, felt-report and moment tensor APIs | EMSC search, count, event lookup and event resource |

Both clients share HTTP retry logic and the FDSN text parser for calendar counts. The USGS service caches its type vocabulary for 24 hours.

---

## Config

| Env Var | Required | Description |
|:--------|:---------|:------------|
| `USGS_BASE_URL` | No | Defaults to `https://earthquake.usgs.gov`. A mirror must serve product files on its own origin with rewritten content URLs, or `magnitudes`, `arrivals`, `aftershock_forecast`, `pager`, `dyfi_places`, `city_shaking` and `shake_alert` downloads fail with `fetch_failed`. |
| `EMSC_BASE_URL` | No | Origin for FDSN, `/testimonies-ws` and `/mtws`. Defaults to `https://www.seismicportal.eu`. |
| `DEFAULT_LIMIT` | No | Events `earthquake_search_events` returns when a call omits `limit`. Defaults to `15`; accepts 1–1,000. |
| `EARTHQUAKE_CLAMP_LIMITS` | No | `true` (default) clamps a search or feed `limit` above 1,000 to 1,000 with a notice and advertises no schema maximum; `false` advertises and enforces `maximum: 1000`. Parsed with `z.stringbool()`. |
| `REQUEST_TIMEOUT_MS` | No | Initial per-attempt HTTP timeout in milliseconds (1,000–120,000). Defaults to `10000`. Requests and retries share a 50-second deadline per call. Automatic EMSC felt-report batches share one `REQUEST_TIMEOUT_MS` budget, including retries and backoff, within that deadline. Feed and FDSN search, count and origin-time retries immediately after local timeouts expand to the remaining deadline. |

---

## Implementation Order

1. Config (`server-config.ts`) and shared HTTP utilities
2. `UsgsService` — feed fetcher + FDSN query client
3. `EmscService` — FDSN queries with degree-radius conversion, felt reports and moment tensors
4. `earthquake_get_feed` tool (USGS feeds, no filters needed)
5. `earthquake_search_events` tool (FDSN query, both sources)
6. `earthquake_get_event` tool (USGS detail and product files, EMSC event and supplements)
7. `earthquake_count_events` tool (both count endpoints and optional FDSN text query)
8. Resources (`earthquake://feed/...` and `earthquake://event/...`)

---

## Domain Mapping

Nouns and their operations across both data sources:

| Noun | USGS Operations | EMSC Operations |
|:-----|:----------------|:----------------|
| **Feed** (pre-computed) | list by tier+window (5 magnitude tiers × 4 windows = 20 feeds) | Not available |
| **Event** | FDSN search, detail and products, count and calendar series | FDSN search, by-ID lookup, felt reports, tensors, count and calendar series |

USGS detail responses embed product metadata and links to files. USGS lists omit `products`. EMSC returns the same bare Feature by ID and in lists. SeismicPortal publishes felt reports and tensors separately.

---

## Workflow Analysis

### `earthquake_get_feed`

Single upstream call to a pre-computed GeoJSON URL:

| # | Call | Purpose |
|:--|:-----|:--------|
| 1 | `GET /earthquakes/feed/v1.0/summary/{mag}_{window}.geojson` | Retrieve complete feed |

Feed URLs are deterministic: `{mag}` ∈ {`all`, `1.0`, `2.5`, `4.5`, `significant`}, `{window}` ∈ {`hour`, `day`, `week`, `month`}. USGS recommends these for real-time display — they're served from CDN with better availability than the query API. Feed counts range from ~0 (significant_hour) to ~10,000+ (all_month) so the tool must communicate when large feeds are returned.

### `earthquake_search_events`

After the selected catalog returns a page, the server requests the total if the page is full. EMSC felt-report batches run concurrently with that lookup.

| # | Call | Purpose |
|:--|:-----|:--------|
| 1 | `GET /fdsnws/event/1/query?format=geojson&{filters}&limit={limit}` (USGS) or `?format=json&…` (EMSC) | Filtered event query |
| 2 | `GET /fdsnws/event/1/count?{filters}` | Full match count when the page fills `limit` |
| 3 | USGS `GET /fdsnws/event/1/application.json` | The event, magnitude, and product type vocabulary, when the first page is empty and the call sent `event_type`, `magnitude_type`, or `product_type`, or when a nonzero first page sent a comma-separated `event_type` list with non-empty members; cached per service for 24 hours |
| 4 | EMSC `GET /testimonies-ws/api/search?unids=[…]` | Only the returned page, up to 400 distinct valid unids per request. A 1,000-ID page splits into 400, 400 and 200. |

Send the bracketed unid list without quotes or spaces. Match the full last component of `properties.eventid` to each unid, preserving event order. `feltreportCount` supplies `emsc_felt_reports` including zero. An unlisted event or HTTP 204 leaves the field absent. Neither rules out shaking. A failed or malformed batch sets top-level `feltReportsUnavailable: true` without losing successful counts or paging. Empty pages, count requests and USGS calls skip these lookups.

USGS uses `format=geojson`; EMSC uses `format=json` (`format=geojson` returns HTTP 400 on EMSC). Both accept the shared time, magnitude, depth, and area filters. USGS supports `maxradiuskm` directly; EMSC accepts `maxradius` in degrees. The service layer selects the format and converts the radius. USGS-only filters (`minalertlevel`, `minsig`, `minfelt`, `minmmi`, `mincdi`, `eventtype`, `producttype`, `reviewstatus`) are omitted for EMSC and disclosed in `ignoredFilters`.

### `earthquake_get_event`

`parseEventId` ([`event-id.ts`](../src/services/usgs/event-id.ts)) first extracts `<id>` from an accepted USGS event page URL (`earthquake.usgs.gov/earthquakes/eventpage/<id>`). Then an ID matching `^\d{8}_\d{7}$` is an EMSC unid and goes to SeismicPortal; every other ID goes to USGS.

| # | Call | Purpose |
|:--|:-----|:--------|
| 1 | USGS `GET /fdsnws/event/1/query?eventid={id}&format=geojson`, or EMSC `GET /fdsnws/event/1/query?eventid={unid}&format=json` | The event; on USGS, with `products` populated |
| 2 | The preferred `phase-data` product's `quakeml.xml` | `magnitudes` and `arrivals`, when requested and the product exists |
| 3 | The selected `oaf` forecast file, or one per published revision for `forecast_version: "all"` | `aftershock_forecast` (`latest` / `first`) or `aftershock_forecasts` (`all`) |
| 4 | Optional `GET /fdsnws/event/1/query?eventid={canonicalId}&format=geojson&includesuperseded=true` (shared when `forecast_version` or `pager_version` is `"first"` or `"all"`), plus the selected `losspager` product's `json/alerts.json`, `json/exposures.json`, and (when listed) `json/comments.json` (omitted when `pager_version` is `"all"`) | `pager` (`latest` / `first`) or `pager_versions` (`all`) |
| 5 | The preferred `dyfi` product's `cdi_zip.txt` | `dyfi_places`, when requested and the product exists |
| 6 | Preferred `losspager` product’s `json/cities.json` | `city_shaking`, independent of `pager` and `pager_version` |
| 7 | Preferred `shake-alert` product’s `summary.json` | `shake_alert` when requested and published |
| 8 | EMSC `GET /testimonies-ws/api/search?eventid={unid}` | Felt reports for a verified event, including resource reads |
| 9 | EMSC `GET /mtws/api/search?format=json&eventid={unid}` | `moment_tensors` on request |

USGS `origins`, `moment_tensors` and `summary` come from the event itself. With all groups at `latest`, at most eight concurrent file downloads follow the event lookup, nine requests total before retries. `first` and `all` share one superseded-product lookup for forecasts and PAGER. PAGER `all` skips the estimate files. Forecast `all` reads up to four revisions concurrently and marks unreadable rows individually.

EMSC returns HTTP 204 for an unknown unid, mapped to `not_found`. Only a verified event starts the independent felt-report and optional tensor requests, up to three requests including the event. On either catalog, one 50-second deadline covers all requests and retries. Caller cancellation propagates.

### `earthquake_count_events`

Read the count first. Only `interval` can add an origin query. Neither calendar grouping nor EMSC felt-report lookups run on a search’s count sub-call.

| # | Call | Purpose |
|:--|:-----|:--------|
| 1 | `GET /fdsnws/event/1/count?format=geojson&{filters}` (USGS) or `?format=json&{filters}` (EMSC) | Returns `{count, maxAllowed}` (USGS) or `{count}` (EMSC) |
| 2 | `GET /fdsnws/event/1/query?{filters}&format=text&orderby=time-asc&limit=20000` | For `interval` and at most 20,000 matches, read the pipe-delimited `EventID` and `Time` columns, interpreting times as UTC with the same effective filters. |
| 3 | USGS `GET /fdsnws/event/1/application.json` | The type vocabulary, when the count is zero and the call sent `event_type`, `magnitude_type`, or `product_type`, or when the count is nonzero and the call sent a comma-separated `event_type` with non-empty members; cached per service for 24 hours |

USGS count endpoint returns `{"count": N, "maxAllowed": 20000}`. When count > maxAllowed, the response also includes `"error": "..."` — the service layer should detect this and set `exceeds_limit: true`, not treat the `error` field as a failure. EMSC count endpoint is the same FDSN spec but returns only `{"count": N}` — no `maxAllowed` field. Use this when the human asks "how many" without needing individual events.

---

## Tool Detail

### `earthquake_get_feed`

**Purpose:** Retrieve a USGS real-time pre-computed feed. These feeds are served from USGS CDN for current activity queries; upstream failures carry recovery guidance.

**Input schema:**
```ts
{
  magnitude_tier: z.enum(['all', '1.0', '2.5', '4.5', 'significant'])
    .default('2.5')
    .describe('Minimum magnitude threshold. "all" includes microseisms (M<1). "significant" is a curated USGS selection based on magnitude, felt reports, and PAGER impact estimates — not purely magnitude-based.'),
  time_window: z.enum(['hour', 'day', 'week', 'month'])
    .default('day')
    .describe('Time window. "hour" typically returns 0–10 events; "month" can exceed 10,000 for "all" tier. Prefer "hour" or "day" for real-time checks.'),
  limit: limitSchema((capRule) => `Events to return per page. Default 15; ${capRule}. Applies to the first page; later pages carry the page size inside the cursor and ignore limit, so set it on the first call.`),
  cursor: z.string().optional()
    .describe("Opaque token for the next page, taken verbatim from a previous call's nextCursor. Omit for the first page. Blank means omitted. Do not construct, parse, or edit it — it encodes a position in the feed snapshot and is rejected if malformed."),
}
```

**Output schema:**
```ts
{
  count: z.number().describe('Number of events returned in this page, not the whole feed.'),
  generated_at: z.string().describe('ISO 8601 UTC timestamp when this feed was generated by USGS.'),
  events: z.array(EarthquakeEventSchema).describe('Earthquake events for this page, newest first.'),
  feed_url: z.string().describe('Source feed URL.'),
}
```

**Enrichment:** `totalCount` (events in the whole feed), `truncated` and `nextCursor` (more events remain), and `notice` (a clamped `limit`, an empty feed or cursor position, or the next page). Each first read retains a serialized generation; continuations slice that generation without fetching again. A blank or whitespace-only `cursor` reads as omitted (fetches the first page, applying `limit` and clamping), while any non-blank malformed cursor (including a valid token padded with whitespace) stays verbatim and fails with `invalid_cursor`. Each page returns `limit` events (default 15), fewer only on the last page, and `nextCursor` advances by that count.

**Limits:** search and feed `limit` share one cap, 1,000, in [`limit-clamp.ts`](../src/mcp-server/tools/limit-clamp.ts). Under the default `EARTHQUAKE_CLAMP_LIMITS=true` the schema advertises `minimum: 1` and no `maximum`; a larger value returns 1,000 events, `notice` names the requested and applied values (joined with any paging sentence), the server logs the clamp, and `earthquake.limit.clamps` counts it. `EARTHQUAKE_CLAMP_LIMITS=false` advertises and enforces `maximum: 1000`, so a larger value fails as `invalid_arguments`. The field's description names the active mode and, on search, the configured `DEFAULT_LIMIT`; both are read from config lazily, after `createApp()` loads `.env`.

**Retention:** a private process-local store owns serialized bytes, with tenant/feed-scoped SHA-256 deduplication and random handles. Both indexes and metadata are charged with a minimum per-record allowance under a 32-MiB retained budget. Expiry is fixed at creation, up to 15 minutes; reuse does not extend it. New reads prune expired records then evict oldest-created records to stay available. Eviction, restart, expiry, and cross-tenant/feed cursor reuse return `cursor_expired`; malformed or legacy cursors return `invalid_cursor`. Oversized snapshots fail before eviction. Cancellation is checked immediately before admission. Fresh parsed response objects prevent caller mutation from changing a retained generation. The bound covers retained payload and charged metadata, not total heap or concurrent fetch/parse/page allocations. A shared capacity budget allows one tenant's traffic to evict another tenant's old generations; anonymous requests share the default tenant.

**Resource paging:** the original URI remains the first page. The separate `/page/{cursor}` template preserves bare-URI dispatch. Each resource page returns 100 events in the compact projection, plus `totalCount`, `truncated`, `nextCursor`, and `next_uri`. Both templates validate the magnitude tier before the time window and both before the cursor or a feed lookup. `invalid_magnitude_tier` and `invalid_time_window` keep code `-32007`, identify the bad segment and carry `retryable: false` with valid replacements in `error.data.recovery.hint`. A malformed cursor on a valid feed gives `invalid_cursor`. Cache hints are private with zero lifetime. Upstream `ServiceUnavailable` failures map to fresh `feed_unavailable` data; `Timeout` failures map to `feed_timeout`, without captured upstream bodies. Availability failures preserve numeric HTTP status and explicit non-retryability; HTTP 501 points to EMSC search. Other error classes and cancellation propagate unchanged.

**Error contract:**
```ts
errors: [
  { reason: 'feed_unavailable', code: ServiceUnavailable,
    when: 'USGS feed endpoint returns a 5xx, serves HTML or an unreadable body, or is unreachable',
    recovery: 'Try a smaller time_window, or use earthquake_search_events as a fallback.' },
  { reason: 'feed_timeout', code: Timeout,
    when: 'USGS feed endpoint did not answer before the request deadline',
    recovery: 'Retry the call, or request a smaller time_window — the "month" and "all" feeds are the largest documents and the slowest to transfer.' },
]
```

---

### `earthquake_search_events`

**Purpose:** Search earthquakes by time range, magnitude, depth, location radius, or impact level. Both USGS and EMSC are global catalogs; USGS provides additional impact products. For location-based queries, provide `latitude`, `longitude`, and `radius_km` together.

Search and count expand years and year-months, pad single digits and give a date without a time an explicit midnight (`2026-10-10` → `2026-10-10T00:00:00`). `updated_after` filters catalog updates via `updatedafter` on both sources, including the count for a full search page. It never constrains the origin bounds. An omitted start means 30 days before the forwarded end or now. The calculation respects explicit offsets and treats offsetless times as UTC.

For all three fields, month 1–12, day 1–31, hour 0–24, minute 0–59 and second 0–60 are valid components. Both tools roll overflowing days, hour 24 and second 60 forward with a notice where the resulting year fits four digits. The server does not check leap-second dates. Out-of-range components fail locally with `invalid_date` so USGS cannot silently shift a month or day of zero. Strictly inverted origin, magnitude or depth pairs fail before fetching with `invalid_range`, both values and recovery on both surfaces. Equal and single bounds remain valid.

Compare rolled UTC instants at the supplied fractional precision before dropping any digits. USGS requests omit nonzero fractions because the catalog can ignore them. A notice records the supplied and forwarded values and explains the effect on events within that second. A generated start needs no notice. Zero fractions, time separators and offsets keep their spelling. EMSC retains fractions. Both tools echo exactly what they send, with string values rendered as literal text.

Both tools accept `magnitude_type` (open string, sent as `magnitudetype`) on either source; EMSC matches `magnitude_type` case-sensitively (including lowercase `mb` and `mw` and historical uppercase `ML` and `MD`) and has no `mww` — it uses `mw` for moment magnitude. On an EMSC zero count or empty first search page, `emscMagnitudeCaseNotice` points `mww` (any case) to `"mw"` and suggests lowercase for other mixed- or uppercase values. `product_type` (open string, `producttype`) and `review_status` (`automatic`/`reviewed`, `reviewstatus`) are USGS-only. Blank values mean omitted. EMSC queries/counts omit unsupported values, name them in `ignoredFilters`, and echo only applied filters.

`min_mmi` (sent as `minmmi`) and `min_cdi` (`mincdi`) floor the ShakeMap and DYFI intensities at 1–12. `min_mmi` matches the strongest shaking the ShakeMap models on land; shaking offshore can be stronger and is not matched. Both are USGS-only and sent only when supplied; an event without a ShakeMap (or one with no intensity on land) or without DYFI reports never matches. USGS answers a value outside 0–12 with HTTP 400, and local validation rejects one before any request.

**Selected input fields:** The complete shared filter schema is in [`query-params.ts`](../src/mcp-server/tools/query-params.ts).
```ts
{
  start_time: z.string().optional()
    .describe('Start of time range as ISO 8601 (e.g. "2026-01-01" or "2026-05-23T00:00:00"). Defaults to 30 days before end_time (or before the current time) if omitted — applied server-side so USGS and EMSC honor the same window.'),
  end_time: z.string().optional()
    .describe('End of time range as ISO 8601. Defaults to current time if omitted.'),
  updated_after: z.string().optional()
    .describe('Catalog update cutoff, independent of the origin window. Set start_time for older events.'),
  min_magnitude: z.number().min(-1).max(10).optional()
    .describe('Minimum magnitude (Richter or equivalent). M2.5+ is felt by some people; M5+ can cause damage; M7+ is major.'),
  max_magnitude: z.number().min(-1).max(10).optional()
    .describe('Maximum magnitude.'),
  latitude: z.number().min(-90).max(90).optional()
    .describe('Latitude for radius search. Requires longitude and radius_km.'),
  longitude: z.number().min(-180).max(180).optional()
    .describe('Longitude for radius search. Requires latitude and radius_km.'),
  radius_km: z.number().min(0).max(20001.6).optional()
    .describe('Search radius in kilometers from the lat/lon point. 100 km covers a metro region; 500 km covers a large country. Converted to degrees for EMSC (1° ≈ 111.2 km).'),
  min_depth_km: z.number().min(-100).max(1000).optional()
    .describe('Minimum depth in kilometers. Shallow quakes (0–70 km) typically cause more surface damage than deep quakes (>300 km).'),
  max_depth_km: z.number().min(-100).max(1000).optional()
    .describe('Maximum depth in kilometers.'),
  alert_level: z.enum(['green', 'yellow', 'orange', 'red']).optional()
    .describe('Minimum PAGER alert level. PAGER estimates economic loss and casualties. "green" = minimal impact; "red" = extreme. Only available from USGS.'),
  min_felt: z.number().int().min(1).optional()
    .describe('Minimum number of DYFI (Did You Feel It?) reports. Use to find events with confirmed public impact. Only available from USGS.'),
  min_significance: z.number().int().optional()
    .describe('Minimum USGS significance score (0–2000+). Combines magnitude, felt reports, and PAGER estimates. Significant events typically score 600+. Only available from USGS.'),
  min_mmi: z.number().min(1).max(12).optional()
    .describe('Minimum ShakeMap intensity on the Modified Mercalli scale (1–12): the strongest shaking USGS modeled on land for the event, e.g. 7 for very strong shaking; shaking offshore can be stronger and is not matched. Finds shaking a magnitude floor or alert_level misses. An event without a ShakeMap, or whose ShakeMap has no intensity on land, never matches; product_type "shakemap" requires one at any intensity. Only available from USGS.'),
  min_cdi: z.number().min(1).max(12).optional()
    .describe('Minimum DYFI (Did You Feel It?) community intensity (1–12): the strongest shaking people reported for the event. An event without DYFI reports never matches. Only available from USGS.'),
  source: z.enum(['usgs', 'emsc']).default('usgs')
    .describe('USGS includes PAGER, DYFI and ShakeMap; EMSC (European-Mediterranean Seismological Centre) is an independent global catalog, with densest station coverage around Europe/Mediterranean and no such impact products. earthquake_get_event accepts IDs from either source.'),
  limit: limitSchema((capRule) => `Events to return per call. Default ${getServerConfig().defaultLimit}; ${capRule}. Combine with offset to retrieve match sets larger than one call can return.`),
  order_by: z.enum(['time', 'time-asc', 'magnitude', 'magnitude-asc']).default('time')
    .describe('Sort order. "time" returns newest first; "magnitude" returns largest first.'),
}
```

**Output schema:**
```ts
{
  count: z.number().describe('Number of events returned.'),
  source: z.enum(['usgs', 'emsc']).describe('Data source used.'),
  events: z.array(EarthquakeEventSchema).describe('Matching earthquake events.'),
}
```

**Enrichment (both client surfaces):** `totalCount` is inferred as `offset - 1 + returned events` for nonempty short pages; an empty first page establishes zero, while an empty later page establishes no total. Full pages keep the count sub-call and `countUnavailable` on failure. `truncated`, `nextOffset`, and `notice` guide continuation; `queryEcho` contains effective defaults and applied filters only. `feltReportsUnavailable` flags incomplete EMSC felt-report reads independently of `countUnavailable`.

**Unlisted type values:** `event_type`, `magnitude_type`, and `product_type` are open strings USGS matches case-insensitively, and it answers a value outside its vocabulary with zero events. `buildQueryParams` trims comma-separated `event_type` members before forwarding. When a USGS search's first page (no `offset`, or `offset` 1) or a USGS count comes back empty and the call sent any of the three, [`vocabulary-notice.ts`](../src/mcp-server/tools/vocabulary-notice.ts) checks each value against `eventtypes`, `magnitudetypes`, and `producttypes` from `application.json`: `event_type` split on commas and deduplicated (skipping empty segments alongside non-empty members, while an all-empty value such as `","` keeps its empty segments on the zero-result path); the other two whole. Comma-separated `event_type` lists are also checked for unlisted non-empty members on nonzero USGS counts and nonzero first search pages (`unlistedEventTypeListNotice`); empty segments alongside valid members are ignored, and single-value filters make no lookup on nonzero calls. Each unlisted value gets a sentence in input order (`<field> "<value>" is not a listed USGS <kind> type`), suggesting the listed values it equals once case and `-`, `_`, and spaces are ignored, joined with " or ", and one closing sentence follows: `USGS matches an unlisted value against no events.` Search puts zero-result sentences after `No events matched the query.` in place of the broadening advice, and combines them with date and limit notices. Count combines its type hints with date and interval notices. Values are quoted as JSON strings; `structuredContent.notice` carries them raw, and the `content[]` render escapes them. No vocabulary lookup runs on a later page, an EMSC call, a nonzero call without a comma-separated `event_type`, or a zero call without the three. The read is one attempt bounded by `REQUEST_TIMEOUT_MS` and what remains of the call's deadline, skipped when none remains; any failure (non-2xx, timeout, network error, HTML, a body without the three string arrays) logs a warning and leaves the result as it was, while cancellation propagates. One parsed copy per `UsgsService` serves every caller for 24 hours; a failure is not cached, and concurrent first calls fetch independently. On an EMSC zero count or empty first search page, `emscMagnitudeCaseNotice` points `mww` (any case) to `"mw"` and suggests lowercase for other mixed- or uppercase `magnitude_type` values.

Each call sends the applied `limit` upstream and returns every event the page holds: exactly `limit`, fewer only on the last page. `nextOffset` is the input offset (default 1) plus the events returned, and `truncated` requires a full page with unknown total or more matches. `queryEcho.limit` is the applied limit, after any clamp (see **Limits** under `earthquake_get_feed`). Search does not freeze the upstream catalog. Feed fetching, standalone counts, and each search's query/count chain share a 50-second deadline across attempts and backoff. On feed and FDSN search, count and origin-time requests, `withTimeoutExpansion` ([`upstream-call.ts`](../src/services/upstream-call.ts)) caps attempt 1 at `Math.min(REQUEST_TIMEOUT_MS, remainingMs)`, expands a retry immediately after a local `FetchTimeout` to `remainingMs`, and resets any other transient failure (5xx including 504, 408/425, 429, HTML body, dropped connection, or network error) back to the per-attempt cap. An optional count timeout preserves the page with `countUnavailable`; caller cancellation propagates.

**Error contract:**
```ts
errors: [
  { reason: 'invalid_date', code: ValidationError,
    when: 'A date or time component in start_time, end_time or updated_after is outside its accepted range',
    recovery: 'Correct the named field using the allowed date and time components.' },
  { reason: 'invalid_range', code: ValidationError,
    when: 'Minimum magnitude or depth exceeds its maximum, or start_time is after end_time',
    recovery: 'Swap or correct the named bounds; equal and single bounds are accepted.' },
  { reason: 'invalid_radius', code: ValidationError,
    when: 'latitude or longitude provided without radius_km, or vice versa',
    recovery: 'Provide latitude, longitude, and radius_km together for a location-based search.' },
  { reason: 'invalid_bounding_box', code: ValidationError,
    when: 'min_latitude exceeds max_latitude, or min_longitude exceeds max_longitude',
    recovery: 'Swap the inverted pair so the minimum is not above the maximum.' },
  { reason: 'source_unavailable', code: ServiceUnavailable,
    when: 'Selected source API returns a 5xx, serves HTML or an unreadable body, or is unreachable',
    recovery: 'Try the other source (usgs or emsc) or retry after a short delay.' },
  { reason: 'source_timeout', code: Timeout,
    when: 'Selected source API did not answer before the request deadline',
    recovery: 'Narrow the time range, raise min_magnitude, or lower limit so the upstream query returns faster, then retry. Use earthquake_count_events first to size the match set.' },
  { reason: 'upstream_rejected', code: InvalidParams,
    when: 'The source API rejected the query parameters and explained why in its response body',
    recovery: 'Read the upstream reason in the error message, correct that parameter, and call again.' },
  { reason: 'upstream_rejected_no_reason', code: InvalidParams,
    when: 'The source API rejected the query but its response body carried no usable explanation',
    recovery: 'Re-check the supplied parameters, or retry with the other source.' },
]
```

---

### `earthquake_get_event`

Look up an ID from feed or search results, or a USGS event page URL. USGS `detail` can include PAGER, ShakeMap, DYFI, focal mechanism, ground failure, origin quality, finite-fault models, sequence bounds, links, notices and observed impacts. EMSC supplies its own felt-report counts. Use `include` on either source for moment tensors.

**Input schema:**
```ts
{
  event_id: z.string().trim().min(1), // parseEventId accepts USGS IDs and event URLs, or EMSC unids
  include: z.array(z.enum(['origins', 'magnitudes', 'moment_tensors', 'arrivals', 'aftershock_forecast', 'pager', 'dyfi_places', 'summary', 'city_shaking', 'shake_alert'])).optional(),
  forecast_version: z.enum(['latest', 'first', 'all']).optional(), // requires aftershock_forecast in include
  pager_version: z.enum(['latest', 'first', 'all']).optional(), // requires pager in include
}
```

**Output schema:**
```ts
{
  event: EarthquakeEventSchema,        // the normalized event a search result carries
  feltReportsUnavailable: FeltReportsUnavailableSchema, // optional EMSC failure marker
  detail: EarthquakeDetailSchema.optional(), // USGS analysis-product projection; absent when no projected field is available, and for EMSC
  origins: z.array(EventOriginSchema).optional(),       // one per `origin` product, preferred first
  magnitudes: z.array(EventMagnitudeSchema).optional(), // event-level magnitudes from the preferred phase-data QuakeML, document order
  moment_tensors: z.array(EventMomentTensorSchema).optional(), // USGS or EMSC solutions, preferred first
  arrivals: z.array(EventArrivalSchema).optional(),     // the QuakeML's preferred origin's arrivals joined to their picks, nearest first
  aftershock_forecast: AftershockForecastSchema.optional(), // every `oaf` forecast.json window and magnitude bin, upstream order
  aftershock_forecasts: AftershockForecastsSchema.optional(), // chronological revisions for forecast_version "all"
  pager: PagerEstimatesSchema.optional(), // selected estimates, impact statements, regional context and exposure for latest or first
  pager_versions: PagerVersionsSchema.optional(), // chronological non-DELETE PAGER version timeline (oldest first), returned when include contains "pager" and pager_version is "all"
  dyfi_places: DyfiPlacesSchema.optional(), // per-place DYFI intensities from cdi_zip.txt ({ place_count, response_count, places[] }), stably sorted by CDI descending
  summary: z.array(EventTextSchema).optional(), // text of every `general-text` product that carries inline text, USGS order
  city_shaking: CityShakingSchema.optional(), // preferred PAGER estimates in descending MMI order
  shake_alert: ShakeAlertSchema.optional(), // post-event summary or MISSED metadata
  unavailable_includes: z.array(UnavailableIncludeSchema).optional(), // not_published | fetch_failed | not_read_from_source
}
```

**Routing:** [`parseEventId`](../src/services/usgs/event-id.ts) accepts a plain USGS ID, a USGS event page URL (`earthquake.usgs.gov/earthquakes/eventpage/<id>` with `https://`, `http://`, or no scheme, optional trailing slash, multi-segment tab path such as `/executive` or `/dyfi/intensity`, query, or fragment, and case-insensitive host), or an EMSC unid. URL-like inputs (containing `://` or starting with `earthquake.usgs.gov`, case-insensitively) are strictly validated — rejecting control characters, whitespace/backslashes, userinfo, explicit ports, non-USGS hosts, malformed percent-encoding, dot-segments, invalid ID characters, and EMSC unids wrapped in a USGS URL — and fail locally as invalid input naming `https://earthquake.usgs.gov/earthquakes/eventpage/<id>`. After extraction, an ID matching `^\d{8}_\d{7}$` is an EMSC unid: it is fetched from SeismicPortal, normalized by the same function EMSC search uses, and returned without `detail` or any USGS request. Every other ID goes to USGS. Canonical IDs and aliases match case-insensitively; an alias returns the preferred event, whose `associated_ids` lists the alias. Event resource URI parameters decode once (`decodeURIComponent`) before `parseEventId`, and the resource routes the same way without `include`.

**EMSC products.** [emsc-products.ts](../src/services/emsc/emsc-products.ts) validates each tensor’s `ev_unid` and moves preferred solutions first in stable order. Each row keeps available source, string ID, Mw, centroid depth and complete strike/dip/rake triples. `scalar_moment_nm` requires both mantissa and exponent. `percent_double_couple` is the reported percentage divided by 100. An empty object means `not_published`. A failed read, malformed result or mismatched unid means `fetch_failed` and leaves publication unknown. EMSC `origins`, `magnitudes` and `arrivals` return `not_read_from_source` because the server skips their XML. All remaining groups return `not_published`. A tensor failure never removes a felt count or vice versa.

**Detail projections (USGS):** `detail.losspager` includes `alert_level`, `version_updated` (ISO 8601 UTC from `updateTime`), and `report_url`. `detail.ground_failure` carries `landslide_alert` and `liquefaction_alert` alongside optional `landslide` and `liquefaction` estimate objects (`aggregate_hazard`, `hazard_alert`, `hazard_1std`, `population`, `population_alert`, `population_1std`), projected from the single-event `ground-failure` product with no extra request; zero values are preserved, while absent, blank, `"None"`, or unparseable 1-std interval strings are omitted.

`detail.finite_fault` projects the first `finite-fault` product, and any further products appear in `other_models[]` with the same fields. `plane_length_km` and `plane_width_km` are segment 1's model plane, the grid USGS inverted over, which is larger than the area that slipped. `segments[]` runs from 1 through the highest numbered strike, dip, length, width or area field within both the declared count and the number of properties on that model. Empty entries preserve interior gaps. An area alone identifies a segment but supplies no dimensions. An absent or invalid count, or no qualifying field, leaves `segments` absent.

Each model retains its own `magnitude`, `magnitude_type`, `review_status`, `model_url` and `top_depth_km` when available. Top depth can be zero or negative and does not establish rupture extent. `max_slip_m` is peak displacement on one modeled patch. Older values can disagree with the model file, so only models with a valid `updateTime` on or after `2019-02-22T00:00:00Z` qualify. This cutoff applies to each model independently of the event time.

`detail.sequence` reads the first `event-sequence` product’s type, UTC start and end, review status, update time and optional circle. Only a valid circle with a positive radius up to 20,001.6 km supplies `region`. This catalog search can begin before the mainshock or extend into the future. Keep each forecast’s own region and window separate.

`detail.links` lists `impact-link` then `general-link` products in source order regardless of `tsunami`. Each needs a label and absolute HTTP(S) destination. The server returns `text`, `url` and optional `source` and `version_updated` without fetching the target. The timestamp belongs to the link product and can differ from a bulletin’s issue time.

`detail.notices` and `detail.observed_impact` read text products ([`text-products.ts`](../src/services/usgs/text-products.ts)): `notices` is every `general-header` product with inline text in USGS order, and `observed_impact` holds the first nonblank `impact-text` statement. `other_statements[]` preserves later distinct statements in USGS order. Exact duplicate converted texts keep the first timestamp. Conflicting statements stay separate. Both read only the inline `""` content entry in the event response and skip URL-only text. Both include `version_updated` when available. Notices and summaries also include `review_status` when published. HTML is converted with htmlparser2's streaming `Tokenizer`: whitespace collapses, entities decode, `script`, `style`, and `title` text is dropped, blocks become blank-line-separated paragraphs, list items start with `- ` (`1. ` in an ordered list), a superscript starting with a letter or digit gets a leading `^`, and link and image URLs follow their text in parentheses. CDATA contributes literal text with normal whitespace handling, through the end of the input if unfinished. This preserves markup and entity spellings that HTML comment handling would discard. Plain text is trimmed and its line endings normalized. `format()` renders each text as a paragraph under its own label line, through the literal-text escaper, so a CommonMark or GFM parse reads the text back exactly.

**Include groups (USGS):** `origins` projects every `origin` product's properties from the response already fetched, so it costs no request. Only a nonblank `eventsource` and `eventsourcecode` supply an `event_id`. Product codes can identify a different record. An origin whose product `source` is `at` (the tsunami warning centers) publishes placeholder nearest-station distances (`0` or `0.01616968`) and zero location errors, so those values are omitted from `origins[]` and `detail.origin`; every other network's zeros are kept. Rows carry `magnitude_error` where published. `moment_tensors` projects every `moment-tensor` product in the response, with no request, in upstream order: index 0 is the preferred tensor, the one `detail.moment_tensor` reads, and later products follow in USGS order. Each row carries its source, the solution source as published, code, derived magnitude and depth, scalar moment, double-couple share, nodal planes, review status, and `version_updated`; duplicate solutions filed under two codes stay as two rows, and `internal-moment-tensor` and `focal-mechanism` products are not included.

`summary` projects every `general-text` product with inline text through the same text-product path as `notices` and costs no request. `magnitudes` and `arrivals` share one download of the preferred `phase-data` product's `quakeml.xml`, parsed with `fast-xml-parser` (attributes kept, namespace prefixes removed, values left as strings, entities unexpanded). `magnitudes` lists the document's event-level magnitudes in document order, summarizing station magnitudes as `station_count`. `arrivals` returns every arrival of the document's `preferredOriginID` origin, joined to its pick and sorted by `distance_deg` ascending; a pick time published without a UTC offset is read as UTC and emitted with `Z`. `aftershock_forecast` downloads the `oaf` product's `forecast.json` and projects every window and bin in upstream order, with epoch-ms times as ISO 8601.

`pager` takes an optional `pager_version` (`"latest"` default, `"first"`, or `"all"`; providing `pager_version` without `"pager"` in `include` fails locally as `invalid_pager_version`). `"latest"` reads the preferred `losspager` product with no `includesuperseded=true` request; `"first"` fetches `includesuperseded=true` for the canonical event ID, filters out `DELETE` entries, sorts chronologically by `updateTime` ascending, selects the earliest entry whose alert level is nonblank and not `"pending"`, and downloads its JSON files; `"all"` fetches `includesuperseded=true` and projects every non-`DELETE` version's `{ version_updated, alert_level }` into `pager_versions` with zero PAGER JSON downloads (working on pre-2017 events that lack JSON files). For `"latest"` and `"first"`, `pager` downloads `json/alerts.json` and `json/exposures.json`, plus `json/comments.json` when the product lists it, all concurrently and concurrently with the other product downloads, and emits `version_updated` and `alert_level` alongside both alerts' `level` and every bracket (`min` and `max` parsed from strings to numbers, `min` inclusive and `max` exclusive; economic bounds in millions of USD; `color` and an unrounded `probability`), `impact1` and `impact2` as an ordered `impact` list with blank statements dropped, and the population exposure's `mmi` axis, `aggregated_exposure` as `population`, and every `country_exposures` row, all-zero rows included.

The selected `json/comments.json` also supplies optional `pager.context` fields `building_vulnerability`, `past_earthquake` and `secondary_hazards`. Trim only outer whitespace and omit blank fields and empty context. These are regional statements, distinct from `detail.observed_impact`.

PAGER writes `UK` for areas assigned to no country: its exposure model files population whose country-grid code matches no country under the `UK` ("Unknown") row of its country table (`losspager/models/exposure.py` and `losspager/utils/country.py` in [usgs/pager](https://github.com/usgs/pager)). Sparse upstream fields stay absent, never defaulted; the alert levels and bracket colors may be absent, while a file missing a bound, a probability, or an exposure array does not parse.

`dyfi_places` ([`dyfi-places.ts`](../src/services/usgs/dyfi-places.ts)) downloads the preferred `dyfi` product's `cdi_zip.txt` in one extra request, parses it with a linear-time RFC 4180 CSV parser (skipping blank and `#`-comment lines, supporting quoted commas/line breaks/`""` escapes, throwing on unclosed/malformed quotes or rows with fewer than 10 columns), formats international `::` rows as `"City, Region, Country"` and US/PR ZIP rows as `"City, State ZIP"` preserving leading zeros, and returns `{ place_count, response_count, places[] }` stably sorted by `cdi` descending (unpaged, sizable on widely felt events). `response_count` sums the returned rows’ `responses`, including suspect rows. It can differ from `detail.dyfi.responses`.

`city_shaking` reads every `all_cities` row in the preferred PAGER `json/cities.json`, even if `pager` uses a different version. Return the available `version_updated`, `city_count` and unpaged `cities`, stably sorted by descending modeled MMI. Preserve duplicate names, coordinates, `is_capital`, published country codes and positive populations. Zero population means unknown. An empty list is valid. PAGER can lag ShakeMap, and timestamps alone cannot identify the revision used.

`shake_alert` covers US West Coast post-event reports. Preserve product `status`, `review_status` and `version_updated` when present. A `MISSED` product without a summary returns just its metadata. Read `announcement` and the Wireless Emergency Alerts report (`phone_alerts`) from the summary. Prefer `initialAlertCollection` over legacy `initial_alert` for seconds after origin, magnitude and optional station count. Keep every city’s name, distance, estimated warning seconds (including zero) and MMI in USGS order. Message issuance, distribution and estimated warning time cannot establish individual receipt.

A group whose product the event lacks is `not_published` with no request; for `pager` (`latest`/`first`) that includes a product listing no `json/alerts.json` or no `json/exposures.json`, as PAGER products published before the JSON files do, though `detail.losspager` still carries their alert and report and `pager_version: "all"` still returns their version timeline. A download that fails, returns non-2xx (a redirect included; it is never followed) or HTML, does not parse, or has a content URL off the configured USGS origin lists its groups as `fetch_failed`; any failed estimate file, including a listed comments file, fails only the `pager` group, which waits for its other downloads to settle first. The event, `detail`, and the other groups still return, and cancellation propagates. One 50-second deadline covers the event request and every product request, retries included; a product request that cannot finish in the remainder degrades its groups to `fetch_failed`.

ShakeMap exposes optional `code_version`. Known legacy maxima are normalized to g for PGA and cm/s for PGV, including logarithmic maxima in early v4 builds and percent-g PGA in legacy products with `download/grid.xyz.zip` and no code version. Non-finite maxima are omitted.

`detail.moment_tensor` can carry planes from a standalone focal mechanism. A complete pair from the preferred tensor takes priority, followed by a complete pair from another tensor or a focal-mechanism product, in upstream order within each product type. If no complete pair exists, a complete single plane from the preferred tensor can still be returned. `nodal_planes_from` identifies the product supplying the planes. Scalar metadata comes from the preferred moment tensor. Both that projection and `moment_tensors[]` keep `percent_double_couple` as published, usually a 0–1 fraction. Read values above 1 as percentages.

**Error contract:**
```ts
errors: [
  { reason: 'invalid_forecast_version', code: ValidationError, retryable: false,
    when: 'forecast_version was provided without "aftershock_forecast" in include',
    recovery: 'Include "aftershock_forecast" when setting forecast_version, or omit forecast_version.' },
  { reason: 'invalid_pager_version', code: ValidationError, retryable: false,
    when: 'pager_version was provided without "pager" in include',
    recovery: 'Include "pager" in the include array when setting pager_version, or omit pager_version.' },
  { reason: 'event_deleted', code: NotFound, retryable: false,
    when: 'USGS reports that the requested event was deleted',
    recovery: 'Search earthquake_search_events around the same time and location for a possible replacement event.' },
  { reason: 'not_found', code: NotFound,
    when: 'No USGS or EMSC event matches the provided event_id',
    recovery: 'Verify the event ID from a feed or search result. USGS IDs are network-specific strings like "us6000sznj" or "hv74966427"; EMSC IDs are an origin date and seven-digit sequence like "20190706_0000043".' },
  { reason: 'source_unavailable', code: ServiceUnavailable,
    when: 'The USGS or EMSC event API returns a 5xx, serves HTML or an unreadable body, or is unreachable',
    recovery: 'Retry after a short delay. The same event also appears in earthquake_search_events results (source=emsc for an EMSC ID), and a recent USGS event in earthquake_get_feed results, which carry the normalized record without the products.' },
  { reason: 'source_timeout', code: Timeout,
    when: 'The USGS or EMSC event API did not answer before the request deadline',
    recovery: 'Retry the same event ID — a single-event lookup carries no filters to reduce. If it keeps timing out, read the event from an earthquake_search_events result (source=emsc for an EMSC ID).' },
]
```

---

### `earthquake_count_events`

**Purpose:** Count earthquakes matching filters without fetching full records. Use for statistical queries ("how many M5+ earthquakes in 2025?") or to gauge result size before calling `earthquake_search_events`.

Use the search filters without `limit`, `offset` or `order_by`. Only count accepts optional `interval` (`day`, `month` or `year`).

**Output schema:**
```ts
{
  count: z.number().describe('Matches across the entire window of this request.'),
  buckets: z.array(z.object({ start: z.string(), count: z.number() })).optional(),
  nextStart: z.string().optional(),
  max_allowed: z.number().nullable().describe('Single-request threshold: 20000 for USGS; null because EMSC count omits it. Offset paging can retrieve larger sets.'),
  source: z.enum(['usgs', 'emsc']).describe('Data source used.'),
  exceeds_limit: z.boolean().describe('Count exceeds the single-request threshold (20000 for EMSC). Use search offset paging or narrower filters.'),
}
```

**Enrichment (both client surfaces):** `queryEcho`, `ignoredFilters`, and `notice`. On a zero count, USGS names unlisted `event_type`, `magnitude_type`, or `product_type` values and EMSC points `mww` (any case) to `"mw"` or suggests lowercase for other mixed- or uppercase `magnitude_type` values; on a nonzero USGS count, comma-separated `event_type` lists also check unlisted non-empty members (see **Unlisted type values** under `earthquake_search_events`).

**Calendar counts.** Pin an omitted end to now and echo it with `interval`. [origin-times.ts](../src/services/origin-times.ts) requires distinct event IDs and preserves the timestamp digits. Compare all fractional digits against the applied bounds. USGS times without a zone are UTC. EMSC supplies `Z`. Any origin outside the window invalidates the whole series. USGS header-only and EMSC HTTP 204 mean zero matches. Above 20,000 initial matches, skip the origin read. A full 20,000 rows cannot prove completeness. In either case, or on a failed or malformed read, retain the initial count with a `notice` and omit both `buckets` and `nextStart`.

On a complete read, derive `count` from all rows so it agrees with the series even if the catalog changed between requests. [count-series.ts](../src/mcp-server/tools/count-series.ts) returns up to 366 UTC calendar periods, oldest first, including zeros. `start` labels the period even when the window clips its edges. An internal boundary starts the next bucket. USGS includes the final instant in the last bucket. EMSC excludes it. Continue with `nextStart` as `start_time`, preserving `queryEcho.end_time`, filters and interval. Append buckets only. Each total covers the entire window of its request.

One 50-second deadline covers every attempt and backoff of a count, whatever `REQUEST_TIMEOUT_MS` is; a retry immediately after a local request timeout expands to the remaining call deadline, and a hung upstream fails as `source_timeout`. A search's count lookup runs under what remains of the search's deadline instead, and origin and vocabulary reads under what remains of the count's.

---

## Shared Schema: `EarthquakeEventSchema`

Selected fields returned by feeds and search results; the complete schema is in [`schemas.ts`](../src/mcp-server/tools/schemas.ts). The service layer normalizes USGS `mag`→`magnitude`, `magType`→`magnitude_type`, and `sig`→`significance`; USGS `time`/`updated` are epoch-millisecond integers converted to ISO 8601. Longitude and latitude come from `geometry.coordinates[0]` and `[1]`, respectively. Depth comes from `geometry.coordinates[2]` (USGS) or `properties.depth` (EMSC), in kilometers. EMSC maps `flynn_region`→`place`, `magtype`→`magnitude_type`, and `unid`→`id`.

```ts
{
  id: z.string().describe('USGS or EMSC event identifier.'),
  title: z.string().describe('Human-readable event summary, e.g. "M 6.0 - 13 km S of Honaunau-Napoopoo, Hawaii". Derived from properties.title (USGS) or constructed from magnitude and flynn_region (EMSC).'),
  magnitude: z.number().nullable().describe('Preferred magnitude value. Mapped from API field "mag". Null when no magnitude was computed for the event (the title renders it as "M ?").'),
  magnitude_type: z.string().describe('Magnitude type (ml, mww, mw, mb, etc.). Mapped from API field "magType" (USGS) or "magtype" (EMSC).'),
  time: z.string().describe('ISO 8601 UTC origin time. Converted from epoch-millisecond integer in USGS responses.'),
  updated: z.string().describe('ISO 8601 UTC time this record was last updated. Converted from epoch-millisecond integer in USGS responses; mapped from "lastupdate" in EMSC responses.'),
  place: z.string().describe('Nearest named location. Mapped from "place" (USGS) or "flynn_region" (EMSC).'),
  latitude: z.number().describe('Epicenter latitude in decimal degrees. Extracted from geometry.coordinates[1] (USGS) or properties.lat (EMSC).'),
  longitude: z.number().describe('Epicenter longitude in decimal degrees. Extracted from geometry.coordinates[0] (USGS) or properties.lon (EMSC).'),
  depth_km: z.number().nullable().describe('Hypocenter depth in kilometers. Extracted from geometry.coordinates[2] (USGS, positive = depth) or properties.depth (EMSC, positive km). Shallow (<70 km), intermediate (70–300 km), or deep (>300 km). Null for events where depth was not measured.'),
  felt: z.number().nullable().describe('Number of reports submitted to Did You Feel It? Null if unreported or EMSC.'),
  emsc_felt_reports: z.number().int().nonnegative().optional().describe('Reports listed by EMSC-CSEM, including explicit zero.'),
  cdi: z.number().nullable().describe('Maximum reported intensity (Community Decimal Intensity, 0–12 scale). USGS only.'),
  mmi: z.number().nullable().describe('Strongest ShakeMap Modified Mercalli intensity modeled on land (1–12); shaking offshore can be stronger. Null if no ShakeMap, no intensity on land (USGS publishes that as 0), or EMSC.'),
  alert: z.enum(['green', 'yellow', 'orange', 'red']).nullable().describe('PAGER estimated impact alert level. Null if not computed. USGS only.'),
  tsunami: z.number().nullable().describe('USGS flag. Historical links appear in detail.links. Check tsunami.gov for current alerts.'),
  significance: z.number().nullable().describe('USGS significance score (0–2000+). Combines magnitude, felt reports, PAGER. Mapped from API field "sig". USGS only.'),
  status: z.enum(['automatic', 'reviewed', 'deleted']).nullable().describe('Review status; null for EMSC, and for a USGS record that publishes none of these values. Automatic detections may be revised.'),
  event_url: z.string().optional().describe('USGS event page URL for full human-readable detail. Present for USGS events only.'),
  detail_url: z.string().optional().describe('URL to fetch the full GeoJSON detail record. Present in USGS list responses.'),
  associated_ids: z.array(z.string()).optional().describe('Other network IDs USGS lists for this event, in upstream order; earthquake_get_event accepts them. Absent when USGS lists none, and for EMSC events.'),
  azimuthal_gap_deg: z.number().optional(),
  num_stations_used: z.number().optional(),
  minimum_distance_deg: z.number().optional(),
  standard_error_s: z.number().optional(),
  product_types: z.array(z.string()).optional(),
}
```

`associated_ids` comes from the comma-wrapped USGS `properties.ids` (`,ci38457511,us70004bn0,`), minus the event's own `id`, and appears on USGS events from feeds, searches, and lookups alike.

---

## Design Decisions

**Product revisions are independent.** Detail groups carry the selected product's publication time. The tensor and the source of its nodal planes can be different products, so each has its own timestamp. ShakeMap's processing time and the forecast model's creation time also differ from publication. Ground-failure area and its interval are expressed in km². Ground failure records which ShakeMap revision it used when USGS publishes it.

**Forecast history preserves missing revisions.** `forecast_version` requires the aftershock forecast include group. Historical forecast and PAGER selectors share a superseded-product lookup. The oldest-first forecast history downloads up to four versions concurrently within the event deadline. A failed revision stays in its position with its available publication timestamp. A successful forecast carries the model name and observed counts where published. Each revision supplies its own optional `region` from `model.parameters` when the shape is a circle with coordinates in range and a positive radius up to 20,001.6 km. Pass `latitude`, `longitude` and `radius_km` from that revision to `earthquake_count_events` with the window’s `start` and `end` mapped to `start_time` and `end_time` and the bin magnitude as `min_magnitude`. Missing or unusable geometry leaves the rest of the forecast intact.

**Why two tools for feeds vs. search?**
USGS recommends its pre-computed, CDN-served feeds for real-time display. `earthquake_get_feed` takes a tier and rolling window, for example `magnitude_tier: "significant"` and `time_window: "day"`. Use search for custom filters.

**Why `earthquake_count_events` as a separate tool?**
A plain count sizes the query without reading event records. Calendar grouping uses a single bounded origin query because adjacent USGS windows share an inclusive endpoint and can double count a boundary event.

**Why EMSC as an alternative source instead of a separate tool?**
Both catalogs use FDSN query parameters. A `source` enum lets callers switch catalogs through the same tool; each adapter handles provider differences, including degree-radius conversion and unsupported filters. EMSC provides an independent global solution for cross-verification.

**EMSC has no `maxradiuskm`.**
USGS supports `maxradiuskm`; EMSC only supports `maxradius` in degrees. The `radius_km` input is always specified in km (more intuitive), and the service layer converts: `degrees = km / 111.2`. This conversion is approximate (Earth isn't a perfect sphere) but well within the precision that matters for seismic queries.

**USGS-only filters omitted for EMSC.**
USGS-specific filters (`alert_level`, `event_type`, `min_cdi`, `min_felt`, `min_mmi`, `min_significance`, `product_type`, `review_status`) are not forwarded when `source=emsc`. `ignoredFilters` names each supplied filter that did not constrain the result, and `queryEcho` omits it. `magnitude_type` applies to both sources.

**Significance score vs. alert level vs. felt reports.**
USGS `significance` combines several measures. The PAGER alert estimates economic losses and casualties, while `min_felt` filters by USGS DYFI submissions. EMSC publishes its own report counts separately from FDSN and cannot filter on them.

**`earthquake_get_event` routes by ID shape.**
An `id` from an EMSC search must close the cross-checking loop `source=emsc` exists for, so the lookup accepts EMSC unids as well as USGS IDs. The two grammars are disjoint — USGS IDs begin with letters, and USGS answers an EMSC unid with 404 — so the ID's shape picks the catalog, with no `source` input. EMSC supplies separate felt-report counts and opt-in moment tensors without USGS `detail`. On USGS, `associated_ids` exposes the other network IDs merged into the event, so an alias that resolves to a different canonical `id` stays traceable.

**`include` groups are opt-in on the tool only.**
Seven of ten USGS groups can require downloads. `origins`, `moment_tensors` and `summary` use the event response. `arrivals`, `dyfi_places` and `city_shaking` can be large unpaged tables. The event resource provides the default lookup including EMSC felt reports. Additional groups require the tool.

**Resources are supplementary.**
Feed and event resources are added for clients that support injectable context (e.g., Claude Desktop resource panel), but the tool surface is self-sufficient. A tool-only agent can do everything.

**No tsunami-detail tool.**
USGS `detail.links` can point to historical bulletins and cancellations. The server never reads the targets. Check [tsunami.gov](https://www.tsunami.gov/) for current status. Wave heights, travel times and live warnings are outside this server’s scope. The USGS `tsunami` flag is null on EMSC.

---

## Known Limitations

- **Single-request threshold.** USGS and EMSC limit each upstream page to 20,000 events. Search returns at most 1,000 events per call and continues with `nextOffset`, including beyond 20,000 matches. `exceeds_limit` describes the request threshold, not a retrieval ceiling. An interval query needs fewer than 20,000 returned rows to establish a complete series.
- **EMSC coverage.** EMSC supplies its own felt reports and opt-in moment tensors. It has no USGS `detail`, PAGER alert, DYFI count or ShakeMap MMI. The server does not read EMSC XML for arrivals, magnitudes or origins. Both catalogs can report different solutions for the same event.
- **Automatic detections may be revised.** Events with `status: automatic` are preliminary — magnitude, location, and even existence may change. Reviewed events are more reliable.
- **Depth can be fixed artificially.** When depth is poorly constrained, USGS may report a fixed depth (typically 10 km or 33 km). These are conventional values, not measured. `depth_type` on `detail.origin` and on each `origins` entry carries the published depth type (e.g. `operator assigned`), which separates an assigned depth from a located one.
- **Superseded origins are not returned.** `origins` lists each origin product USGS currently holds, not earlier versions of one network's solution. (Superseded PAGER versions are accessible opt-in via `include: ['pager']` with `pager_version: 'first'` or `'all'`.)
- **EMSC coordinate conversion is approximate.** Degree-to-km conversion uses 1° = 111.2 km (mean Earth circumference). This is accurate to within ~0.5% globally.
- **Feeds are snapshots.** [USGS updates its summary feeds every minute](https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php). Continuations retain the first-read generation; start a new feed request to read a newer generation.

---

## API Reference

### USGS FDSN Event API

- Base: `https://earthquake.usgs.gov/fdsnws/event/1/`
- Methods: `query`, `count`, `catalogs`, `contributors`, `version`
- Formats used here are `geojson` for event data and counts, and `text` for calendar grouping.
- Default time range: last 30 days if no `starttime`/`endtime` specified
- Limit: 1–20,000 events per query
- Default order: `time` (newest first)
- Circle search requires all three of `latitude`, `longitude`, `maxradiuskm` (or `maxradius` in degrees)
- An `eventid` query returns one Feature and its available products. The canonical Feature lists aliases in `properties.ids`. A 404 returns `not_found`. A 409 establishes `event_deleted`; one `includedeleted=true` lookup within the remaining deadline can recover the deleted record's time, coordinates, and magnitude. Enrichment requires a matching ID or alias and deleted status. A failed enrichment preserves the deletion error.
- Product content files are linked from `products.<type>[].contents.<file>.url`. The `include` groups read the preferred `phase-data` product's `quakeml.xml` (QuakeML: event magnitudes, origins, arrivals, picks), the `oaf` product's `forecast.json`, the selected `losspager` product's `json/alerts.json`, `json/exposures.json`, and, if listed, `json/comments.json`. The preferred products supply `losspager` `json/cities.json`, `shake-alert` `summary.json` and `dyfi` `cdi_zip.txt`. Historical forecasts and PAGER share `includesuperseded=true`. Sampled PAGER products last updated from September 2017 on list the alerts, exposures and comments files under `json/`, and 2026 products also carry root-level copies; those last updated through February 2017 carry `pager.xml` and `exposure.xml` instead. Only URLs on the configured base URL's origin are requested.
- Empty results: returns GeoJSON FeatureCollection with `count: 0` and `features: []` at HTTP 200 (not 404) by default; pass `nodata=404` to get HTTP 404 on empty results instead — do NOT set this, let the service layer detect `features.length === 0`
- Error format: plain text `Error {code}: {reason}\n\n{detail}` for all client errors (4xx). Parse by HTTP status, not response body.

### USGS Real-time Feeds

- Base: `https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/`
- Pattern: `{magnitude_tier}_{time_window}.geojson`
- Magnitude tiers: `all`, `1.0`, `2.5`, `4.5`, `significant`
- Time windows: `hour`, `day`, `week`, `month`
- Representative counts (2026-05-23): significant_month≈8, 2.5_week≈331, all_day≈260, all_month≈10,000+
- Metadata includes `generated` (ms epoch), `count`, `api` version, and source `url`

### EMSC SeismicPortal FDSN API

- Base: `https://www.seismicportal.eu/fdsnws/event/1/`
- Use `json` for events and counts, `text` for calendar grouping. EMSC rejects `format=geojson`.
- Supports same FDSN parameters as USGS with exceptions:
  - No `maxradiuskm` — use `maxradius` in degrees only
  - No `alertlevel`/`minalertlevel`, `minfelt`, `minsig`, `minmmi`, `mincdi`, `eventtype`, `producttype`, or `reviewstatus` parameters; `minmmi`, `mincdi`, and `eventtype` fail the whole request with HTTP 400 `Unknown request parameters(s)`
  - No `detail` per-event URL with products block
- `eventid={unid}&format=json` returns a bare `Feature` (no collection wrapper) identical to the search result's. An unknown or malformed unid returns HTTP 204 with an empty body; `nodata=404` is never sent, because its 404 body echoes an internal host.
- Response shape differs from USGS: properties use `lat`/`lon`/`depth` (lat/lon also duplicated in `geometry.coordinates`), `flynn_region` instead of `place`, `magtype` (lowercase) instead of `magType`, `unid` as primary ID, no `url`/`detail`/`felt`/`cdi`/`mmi`/`alert`/`tsunami`/`sig` fields
- Count endpoint returns `{"count": N}` only — no `maxAllowed` field
- Separate [EMSC-CSEM](https://www.seismicportal.eu/terms.html) services supply felt counts (`/testimonies-ws/api/search`) and requested tensor solutions (`/mtws/api/search`).
- No default time window — omitting `starttime` queries the entire catalog (~27 years), unlike USGS's 30-day default. The server always sends an explicit `starttime` so both sources honor the documented 30-day window.
- Limit: 20,000 events per query (increased from 5,000 in 2023)

### Magnitude Types Reference

| Code | Scale | Notes |
|:-----|:------|:------|
| `ml` | Local magnitude | Short-period instruments; common for small regional events |
| `mw` / `mww` | Moment magnitude | Preferred for large events; physically meaningful |
| `mb` | Body-wave magnitude | Teleseismic P-waves; tends to saturate above M6 |
| `ms` | Surface-wave magnitude | Long-period surface waves; saturates above M8 |
| `mwr` | Regional moment magnitude | Waveform inversion, regional distances |

---

## Decisions Log

| Date | Decision | Rationale |
|:-----|:---------|:----------|
| 2026-05-23 | Two-service design (USGS + EMSC) vs. USGS-only | EMSC probed successfully — JSON format, same FDSN parameters (minus `maxradiuskm`), live events returned. Adds European coverage and independent verification. Cost: one degree-conversion, minor output normalization. Worth it. |
| 2026-05-23 | `earthquake_get_feed` as a distinct tool from `earthquake_search_events` | USGS explicitly recommends feeds for real-time display. Feeds are CDN-served, faster, and more available than the query API. Different enough in access pattern to warrant a separate tool rather than a `mode` parameter. |
| 2026-05-23 | `earthquake_count_events` as a separate tool | USGS count endpoint is cheap and returns `maxAllowed` — surfacing the truncation risk cleanly is only possible as a distinct call. Statistical queries shouldn't be forced through a full fetch. |
| 2026-05-23 | No EMSC-specific tool; `source` enum on `earthquake_search_events` instead | EMSC speaks the same FDSN spec. A parallel tool would duplicate the entire parameter set for one API difference (degree radius). The `source` enum is simpler and keeps the surface tight. |
| 2026-05-23 | `radius_km` input for both sources, converted to degrees for EMSC | "km" is universally more intuitive than degrees for location queries. The server absorbs the conversion complexity (1° ≈ 111.2 km). Agents shouldn't know or care about the EMSC coordinate system limitation. |
| 2026-05-23 | No resources for search results | Feeds and individual events have stable URIs; search results do not (they're parameterized queries). Resources cover addressable entities only. |
| 2026-05-23 | No prompts | Pure data-access server. No recurring multi-step interaction patterns that a prompt template would structure. |
| 2026-05-23 | Initial `earthquake_get_event` scope | The initial lookup projected USGS analysis products only. The 2026-10-28 ID-routing decision extended lookup to EMSC. |
| 2026-05-23 | Expose `significance`, `cdi`, `mmi`, `felt` in event schema | These fields appear directly in USGS list responses (not just event detail). They're what distinguishes the USGS feed from a generic seismograph — the "did anyone feel this?" and "how bad could it get?" signals that serve journalists and public safety use cases. |
| 2026-10-28 | One clamped count cap (1,000) on search and feed `limit`, replacing the 24,000-byte page budget | Cutting each page to a byte budget returned fewer events than `limit`, so a caller stepping `offset` by `limit` skipped events, and search fetched at most 100 candidates whatever `limit` asked for. A count cap returns exactly `limit` events. A larger value clamps with a notice instead of failing, and the schema advertises no `maximum`, so it never names a ceiling the tool does not serve. `EARTHQUAKE_CLAMP_LIMITS=false` restores a strict `maximum: 1000`. The cap sits below USGS's 20,000 per request because 1,000 full events already serialize to about 1.2 MB. Feed resources keep a fixed 100-event page. |
| 2026-10-28 | `origins` from `origin` products, not from the phase-data QuakeML | Every contributed origin product's properties are already in the event response, so the group costs no request and lists one solution per origin product, preferred first. The QuakeML is downloaded only for `magnitudes` and `arrivals`. |
| 2026-10-28 | `arrivals`: the preferred origin's only, uncapped, nearest first | The phase-data document can carry several origins, each with its own arrival set; `preferredOriginID` names the one the catalog solution used. A cap without continuation would leave the rest unreachable, and the group is opt-in. Sorting by epicentral distance reads the nearest stations first. |
| 2026-10-28 | The event resource takes no `include` | A resource URI addresses an event, not a query. The groups that cost product downloads stay on the tool, where a caller opts in per call. |
| 2026-10-28 | One 50-second deadline per event call | MCP SDK clients time out after 60 seconds by default. Per-attempt timeouts multiplied by retries, or a fresh deadline per chained request, can run past that, so one deadline covers the event request, every product request, and every retry. A product request that cannot finish in what remains degrades its groups to `fetch_failed`. |
| 2026-10-28 | Product content URLs requested only on the configured USGS origin, redirects not followed | Content URLs come from the upstream response. A link naming any origin other than `USGS_BASE_URL`'s is not requested, and its groups degrade to `fetch_failed`. A same-origin URL could still redirect elsewhere, so product requests use `redirect: 'manual'` and any 3xx fails the download the same way; USGS serves `quakeml.xml`, `forecast.json`, and the PAGER JSON files with a direct 200, so no real product needs a hop. |
| 2026-10-28 | `earthquake_get_event` routes EMSC unids by ID shape | `^\d{8}_\d{7}$` IDs go to SeismicPortal's `eventid` query; everything else goes to USGS. The grammars are disjoint (USGS IDs begin with letters, and USGS answers an EMSC unid with 404), so no `source` input is needed, and an `id` from a `source=emsc` search can be looked up. A separate match tool was rejected: by-ID lookup belongs on this tool. |
| 2026-10-28 | SeismicPortal EventID cross-catalog matching left out | Its matches are heuristic (a misfit tuned for M4.5+), each call queries up to five FDSN services live, and most matches name catalogs (INGV, GFZ, ISC) no tool here can fetch. `associated_ids` covers the USGS side: the network IDs USGS already merged into one event. |
| 2026-11-03 | `pager` reads the PAGER JSON files, not `pager.xml` | `pager.xml` also exists on products older than the JSON files, but in two dialects (PAGER 1.0: raw-USD bounds, percent probabilities; 2.x: millions of USD, fractions) at 31–400 KB per event, against at most about 7 KB for the three JSON files. Products without the JSON files report `pager` as `not_published`; `detail.losspager` still carries their alert. |
| 2026-11-03 | `pager` projects ranges, never point estimates or the `summary` flag | PAGER publishes its estimates as probability brackets; `losses.json` point estimates would read as predictions. `alerts.json`'s `summary` flag is undocumented and is not the alert that set the event color (`us6000u18k` flags its yellow fatality alert while the orange economic alert set the event alert), so both alert levels are projected and the caller compares them. |
| 2026-11-03 | A 2xx body that is not the expected document fails without a retry | A body delivered whole that does not parse, or parses to another top-level shape, is what the origin or its cache served, so an immediate repeat returns the same bytes and spends 1–4 s of backoff per attempt from the 50-second budget. It fails as `ServiceUnavailable` with `data.reason: 'malformed_response'`, which the tools map to `source_unavailable` or `feed_unavailable`; a later call may succeed, so the wire keeps `retryable: true`. HTML pages and connections dropped mid-body stay retried. An event lookup that parses to an object other than the requested `Feature` stays `not_found`. |
| 2026-11-03 | A standalone count runs under the same 50-second deadline | The count was the one entry point without a total deadline: four attempts of `REQUEST_TIMEOUT_MS` plus backoff pass 60 seconds once the setting exceeds about 13 seconds. `countEvents` defaults its deadline to the call budget, so no caller can omit it; a search still passes its count lookup what remains of its own deadline. |
| 2026-11-03 | A record missing a value the source always publishes fails the response; none is invented | A record with no ID, origin time, or update time, one whose `properties` is not an object or whose position is unreadable (USGS reads it from a point geometry of numeric longitude and latitude; EMSC from `properties.lat`, `lon`, and `depth`, each falling back to that geometry), and a feed with no `metadata.generated` fail as `malformed_response`, which the tools map to `source_unavailable` or `feed_unavailable`. Dropping the record would shorten the page, and a short page ends the match set through the inferred total, so paging would stop early; making those fields nullable would retype required output. Depth stays nullable, since USGS publishes a null depth on many historical records. An absent or unrecognized USGS `status` becomes `null`, as EMSC's does. |
| 2026-11-03 | USGS `mmi` of exactly 0 becomes `null` | USGS publishes `mmi: 0` when the event's ShakeMap models no intensity on land (its `maxmmi`, `maxpga`, and `maxpgv` are `"nan"`, typical of offshore events), and the Modified Mercalli scale starts at I. Every sampled `mmi: 0` event had a `"nan"` ShakeMap maximum and no nonzero one did, and no published value fell between 0 and 1, so the rule is `=== 0`, not `< 1`. `cdi: 0` is left alone: there the DYFI product itself publishes `maxmmi: "0.0"`. |
| 2026-11-03 | `min_mmi` and `min_cdi` floor at 1, not USGS's 0 | USGS accepts 0–12, but reads `minmmi=0` as "has a ShakeMap" and matches the events whose `mmi` is the 0 placeholder reported as `null`, so a `min_mmi: 0` result would carry events that look unfiltered. Both scales start at I, and no published value lies between 0 and 1 (`minmmi=0.1` and `minmmi=1` count the same events), so 1 loses nothing; `product_type: "shakemap"` or `"dyfi"` asks the has-a-product question. |
| 2026-11-03 | An unlisted type value is named after a zero, never rejected before the request | `event_type`, `magnitude_type`, and `product_type` stay open strings and are still sent, so a value USGS adds works before the cached list knows it. Checking only a zero USGS result keeps every nonzero call free of the extra read (extended in 2026-12-05 to check comma-separated `event_type` lists on nonzero first pages and counts, while single-value filters stay zero-cost), and the read is advisory: one attempt inside the call's deadline, any failure leaving the result as it was. Suggestions are exact matches once case and `-`, `_`, and spaces are ignored; substring or fuzzy matching would offer `internal-moment-tensor` and `trump-moment-tensor` for `moment_tensor`. Concurrent first calls fetch independently rather than share one in-flight read, which would tie every waiting caller to the first caller's signal. EMSC is not checked against a vocabulary: it publishes none and matches magnitude types case-sensitively (`mww` counts 0 there). |
| 2026-12-05 | EMSC `mww` zero-result hint points to `"mw"` | EMSC matches `magnitude_type` case-sensitively (including lowercase `mb`/`mw` and historical uppercase `ML`/`MD`) and has no `mww`. On an EMSC zero count or empty first search page, `mww` (any case) explicitly points to `"mw"` for moment magnitude instead of silently suggesting lowercase `"mww"`, while other mixed-/uppercase values suggest lowercase. |
| 2026-12-05 | Timeout-retry expansion on feed, search, and count calls | Slow multi-year counts or large feeds can legitimately take more than the 10-second initial attempt cap. `withTimeoutExpansion` keeps attempt 1 bounded by `REQUEST_TIMEOUT_MS` so hung connections fail fast, expands a retry immediately after a local `FetchTimeout` to the remaining 50-second call deadline, and resets any other transient failure (5xx/504, 408/425, 429, HTML, dropped body, network error) back to the per-attempt cap. |
| 2026-12-05 | Blank `cursor` on `earthquake_get_feed` reads as omitted | Form-based MCP clients often send `cursor: ""` for an unfilled optional field. Treating blank/whitespace-only `cursor` as omitted fetches the first page (applying `limit` and clamping), while keeping any non-blank malformed token (including whitespace-padded cursors) rejected with `invalid_cursor`. |
| 2026-12-05 | Accept USGS event page URLs in `earthquake_get_event` and `earthquake://event/{event_id}` | Callers frequently copy a USGS event link directly (`earthquake.usgs.gov/earthquakes/eventpage/<id>`). `parseEventId` accepts `https://`, `http://`, or schemeless URLs with optional trailing slash, tab paths, query, or fragment and case-insensitive host, while strictly rejecting malformed/non-USGS/userinfo/explicit-port/dot-segment URLs and EMSC unids wrapped in a USGS URL locally before any network call. |
| 2026-12-05 | `dyfi_places` include group reads `cdi_zip.txt` | Per-place DYFI intensities live in the preferred `dyfi` product's `cdi_zip.txt`. Exposing them as an opt-in include group (one extra request, RFC 4180 CSV parser, stably sorted by CDI descending, unpaged) avoids bloating default event responses on widely felt quakes while giving callers full community-level intensity data. |
| 2026-12-05 | Project `detail.ground_failure` aggregate hazard and population estimates | USGS already embeds landslide and liquefaction aggregate hazard values, population exposure estimates, per-metric alert colors, and 1-std intervals in the single-event `ground-failure` product properties. Exposing them under `detail.ground_failure.{landslide, liquefaction}` costs zero extra requests, preserves zeros, and omits `"None"`/unparseable 1-std ranges. |
| 2026-12-05 | PAGER version timestamps and `pager_version` (`latest`/`first`/`all`) | PAGER alerts revise over hours after a major quake. Surfacing `version_updated` on `detail.losspager` and `pager` shows freshness at zero cost; optional `pager_version` (gated on `"pager"` in `include` via `invalid_pager_version`) lets callers compare the earliest non-`pending` release (`first`) or inspect the full chronological non-`DELETE` timeline in `pager_versions` (`all`, zero JSON downloads, works on pre-2017 events) without penalizing default `"latest"` calls with `includesuperseded=true`. |
| 2026-12-17 | `finite_fault` reports `plane_length_km` and `plane_width_km`, with `segments[]` and `other_models[]`, replacing `rupture_length_km` and `rupture_width_km` (#108) | The values USGS publishes as model length and width are segment 1's modeled plane, the grid the inversion ran over, which is larger than the area that slipped, so "rupture" misnamed them. Per-segment strike, dip, length, and width and every further model USGS filed carry what a single plane cannot. |
| 2026-12-17 | Origins from `at` drop placeholder minimum distances (`0`, `0.01616968`) and zero location errors; other networks' zeros are kept (#112) | Only the `at` tsunami-warning-center origins publish those values as fillers for a quantity they never computed, while other networks publish zeros that carry meaning: `ok` and `tx` round a real nearest-station distance to `0.0`, and `ak` gives a `0.0` depth error on an operator-assigned depth. Dropping zeros everywhere would erase measurements; keying on the source removes only the fillers. |
| 2026-12-17 | Text products (`notices`, `observed_impact`, `summary`) read only inline text, convert HTML with htmlparser2's streaming `Tokenizer`, and render through the literal-text escaper (#109) | The text lives under each product's inline content entry on the response already fetched, so no request is added, and a product whose text sits only at a URL is skipped rather than fetched. The tokenizer does constant work per token with no open-element stack, so cost is linear in input size. The escaper keeps URLs and markup characters from changing meaning in a CommonMark or GFM parse of `content[]`. |
| 2026-12-17 | `moment_tensors` lists every `moment-tensor` product in upstream order, preferred = index 0, the tensor `detail.moment_tensor` reads (#111) | USGS orders contributed products preferred first, and `detail.moment_tensor` already reads that product, so the group's first row and the detail group name the same solution. Depth and nodal planes differ between networks, and the rows cost no request because the products are in the event response. |

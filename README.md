<div align="center">
  <h1>@cyanheads/earthquake-mcp-server</h1>
  <p><b>Search USGS and EMSC seismic data — real-time feeds, event queries, and earthquake counts via MCP. STDIO or Streamable HTTP.</b>
  <div>4 Tools • 3 Resources</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.6.1-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/earthquake-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/earthquake-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/earthquake-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0%2B-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/earthquake-mcp-server/releases/latest/download/earthquake-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22earthquake-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fearthquake-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://earthquake.caseyjhand.com/mcp](https://earthquake.caseyjhand.com/mcp)

</div>

---

## Overview

Seismic data from USGS ComCat and the [EMSC-CSEM SeismicPortal](https://www.seismicportal.eu/terms.html). Check current activity, compare events across catalogs and count them by UTC day, month or year. Runs over stdio or Streamable HTTP, including the public endpoint above.

### Tools

| Tool | Description |
|:---|:---|
| `earthquake_get_feed` | Fetch a USGS pre-computed real-time earthquake feed by magnitude tier and time window |
| `earthquake_search_events` | Search earthquakes by time range, magnitude, depth, location radius, PAGER alert level, felt reports, or ShakeMap and DYFI intensity |
| `earthquake_count_events` | Count matches in either catalog, optionally grouped by UTC calendar period |
| `earthquake_get_event` | Look up a USGS ID, USGS event page URL or EMSC unid. Read felt reports and moment tensors from either catalog, or USGS analyses, forecasts and post-event summaries |

### Resources

| Resource | Description |
|:---|:---|
| `earthquake://feed/{magnitude_tier}/{time_window}` | First 100-event page of a USGS real-time feed, with an exact continuation URI |
| `earthquake://feed/{magnitude_tier}/{time_window}/page/{cursor}` | Continue the retained feed generation using the returned `next_uri` |
| `earthquake://event/{event_id}` | The default event lookup, including USGS `detail` or available EMSC felt-report counts. Percent-encode USGS event page URLs |

### Skill

| Skill | Description |
|:---|:---|
| [`earthquake-guide`](skills/earthquake-guide/SKILL.md) | Agent guide for the `earthquake_*` tools: identifier chains between USGS and EMSC, coverage and magnitude-scale gates, and when product and `include` groups answer a question. Loaded by plugin hosts from `skills/` and served over MCP as `skill://earthquake-guide/SKILL.md` |

## Capability reference

All four tools treat an exact `""` in an optional string field as omission. Defaults and `include` requirements still apply. `event_id` must be nonblank.

### `earthquake_get_feed` <sub>tool</sub>

- Choose a magnitude tier (`all`, `1.0`, `2.5`, `4.5`, `significant`, default `2.5`) and a window (`hour`, `day`, `week`, `month`, default `day`). USGS caches these feeds; use `earthquake_search_events` for historical or filtered queries.
- Returns events, page count, generation time, and source feed URL. `all` includes microseisms; `significant` is USGS-curated using magnitude, felt reports, and PAGER impact.
- Each page returns `limit` events (default 15), fewer only on the last page. A `limit` above 1,000 returns 1,000 with a notice naming the requested and applied values; with `EARTHQUAKE_CLAMP_LIMITS=false` it is rejected instead. `limit` applies to the first page; later pages keep the page size in the cursor. `totalCount` reports the whole feed; pass `nextCursor` back unchanged with the same tier and window.
- Continuations read the first-read generation, unaffected by upstream edits. A blank or whitespace-only `cursor` reads as omitted (fetches the first page, applying `limit` and clamping), while any non-blank malformed cursor (including a valid token padded with whitespace) fails with `invalid_cursor`. Retention lasts up to 15 minutes, subject to capacity eviction and restart. `cursor_expired` means restart without a cursor; legacy cursors must also be restarted.

---

### `earthquake_search_events` <sub>tool</sub>

- Search `usgs` (default) or `emsc` by time, magnitude, depth, radius, or bounding box. A radius requires `latitude`, `longitude`, and `radius_km` together; box edges are independently optional, support antimeridian bounds up to ±360°, and intersect a supplied circle.
- Returns normalized events with `event_type`, EMSC's `event_certainty`, and USGS's `associated_ids` (other network IDs merged into the event). `ignoredFilters` names unsupported filters; `queryEcho` reports the effective query.
- EMSC search and individual lookups return `emsc_felt_reports` when listed, including zero. An unlisted count stays absent. Neither implies nobody felt shaking. Top-level `feltReportsUnavailable: true` marks incomplete lookups and preserves successful counts. `felt` and `min_felt` remain USGS DYFI only.
- USGS search, feed, and event records also carry published location-quality measures (`azimuthal_gap_deg`, `num_stations_used`, `minimum_distance_deg`, `standard_error_s`) and the available `product_types`. Missing measures are omitted individually.
- Both search and count accept open `magnitude_type` values on either source; EMSC matches `magnitude_type` case-sensitively (including lowercase `mb` and `mw` and historical uppercase `ML` and `MD`) and has no `mww` — it uses `mw` for moment magnitude. `product_type` (required product, e.g. `moment-tensor`) and `review_status` (`automatic` or `reviewed`) apply only to USGS; EMSC names them in `ignoredFilters`. Blank values mean omitted.
- `event_type`, `magnitude_type`, and `product_type` stay open strings; USGS matches them case-insensitively, and `event_type` takes a comma-separated list. USGS answers a value outside its published vocabulary with zero events, so when a USGS search's first page or a USGS count comes back empty, `notice` names each unlisted value and the listed values it equals once case and `-`, `_`, and spaces are ignored: `product_type "moment_tensor"` suggests `"moment-tensor"`. Comma-separated `event_type` lists are also checked for unlisted non-empty members on nonzero USGS counts and nonzero first search pages (empty comma segments alongside valid members are ignored; single-value filters make no lookup on nonzero calls). The vocabulary read is one attempt within the call's deadline, cached for 24 hours; if it fails, the result returns as it would without the check. EMSC publishes no vocabulary; on an EMSC zero count or empty first search page, `mww` (any case) points to `"mw"` while other mixed- or uppercase `magnitude_type` values suggest lowercase, without changing the requested value.
- `min_mmi` (ShakeMap intensity, Modified Mercalli) and `min_cdi` (DYFI community intensity), each 1–12, select events by how strongly they shook, which a magnitude floor or `alert_level` misses. `min_mmi` matches the strongest shaking the ShakeMap models on land; shaking offshore can be stronger and is not matched. Both apply only to USGS: an event without a ShakeMap (or one with no intensity on land) or without DYFI reports never matches, and EMSC names them in `ignoredFilters`.
- Set `start_time` and `end_time` for the origin window. To find revisions, add `updated_after` on either catalog. The default start is still 30 days before the end or now, so include an explicit start for older events.
- All three dates accept a bare year or year and month. Missing components default to January or day 1, and single digits are padded. A date alone means midnight at the start of the day (`2026-10-10T00:00:00`). The default window treats times without an offset as UTC.
- `queryEcho` shows the bounds sent to the catalog. USGS gets whole seconds. The server drops nonzero fractions with a notice for each supplied value, which can change which events qualify within that second. USGS includes the end instant. EMSC excludes it and keeps fractions. Both preserve explicit offsets.
- Sort by time or magnitude in either direction. Each call requests `limit` events upstream (default 15, set by `DEFAULT_LIMIT`) and returns them all, fewer only on the last page. A `limit` above 1,000 returns 1,000 with a notice naming the requested and applied values; with `EARTHQUAKE_CLAMP_LIMITS=false` it is rejected instead. `queryEcho.limit` reports the applied limit. Continue with the returned `nextOffset` (offset plus the events returned, counting from 1) and the same filters, limit, and order. Search pages read the current catalog, so upstream edits can affect later pages.
- Both catalogs roll a day within 1–31 that exceeds its month, hour 24, and second 60 forward with a notice. For example, `2026-02-30` becomes March 2. A month outside 1–12, day outside 1–31, hour above 24, minute above 59, or second above 60 fails locally with `invalid_date`. Strictly inverted magnitude, depth, or origin time bounds fail with `invalid_range`. Time comparisons account for offsets and rollover at the supplied precision, before any USGS truncation. Equal and single bounds remain valid.
- A nonempty short page establishes `totalCount`; an empty first page establishes zero, while an empty later page leaves the total unknown. Full pages use a count lookup, with `countUnavailable` on failure. Feed, search, count, and event calls each share one 50-second deadline across their requests and retries; for search that includes the count lookup. Cancellation remains cancellation.

---

### `earthquake_count_events` <sub>tool</sub>

- Use the same filters and type notices as `earthquake_search_events`. The default start is 30 days before `end_time` or now. Without `interval`, the server reads only the count and any vocabulary needed for type notices. `queryEcho` reports the effective window and filters, and `ignoredFilters` names unsupported filters.
- Set `interval` to `day`, `month` or `year` for up to 366 UTC calendar `buckets` (`start`, `count`), oldest first, including zeros. The window clips the first and last periods. Internal boundaries start the next period. USGS includes the final instant in the last bucket and EMSC excludes it.
- For `nextStart`, repeat with that `start_time`, the same `interval`, filters and `queryEcho.end_time` (pinned to now if omitted). Append only the buckets. Each `count` covers the entire window of its request, including periods beyond the page.
- `exceeds_limit` marks more than 20,000 matches. `max_allowed` is 20,000 for USGS and null for EMSC. Above that threshold, or if the origin query returns a full 20,000 rows, repeats an event ID, includes an out-of-window origin or fails, an interval request returns the original count and a `notice` without buckets or continuation. Shorten the window or raise `min_magnitude` for a series. Search can page beyond 20,000.

---

### `earthquake_get_event` <sub>tool</sub>

- Pass a plain USGS ID (e.g. `us6000sznj`), a USGS event page URL (`earthquake.usgs.gov/earthquakes/eventpage/<id>` with `https://`, `http://`, or no scheme, optional trailing slash, multi-segment tab path such as `/executive` or `/dyfi/intensity`, query, or fragment, and case-insensitive host), or an EMSC unid from a `source=emsc` search (`^\d{8}_\d{7}$`, e.g. `20190706_0000043`). EMSC unids go to EMSC SeismicPortal; USGS IDs and extracted URL IDs go to USGS. Blank IDs and invalid URL-like inputs (including an EMSC unid wrapped in a USGS URL) fail locally as invalid input naming `https://earthquake.usgs.gov/earthquakes/eventpage/<id>`.
- USGS returns the preferred ID and its `associated_ids`. For example, `us70004bn0` resolves to `ci38457511`. Optional `detail` groups include PAGER (`detail.losspager` with `alert_level`, `version_updated`, `report_url`), ShakeMap, DYFI, moment tensor, origin quality (`depth_type` distinguishes assigned depths and `at` placeholder errors are omitted), and ground failure. Missing data leaves impact unknown.
- `detail.observed_impact` keeps the first distinct inline USGS statement and lists further distinct reports in `other_statements`, each with its own timestamp when available. Keep conflicting accounts separate. Read `detail.notices` for location, magnitude and classification caveats. Both groups use only inline text, converting HTML to plain text and preserving literal CDATA.
- `detail.sequence` gives the USGS catalog search window and optional circle. The window can start before the mainshock or extend into the future. Use each forecast revision’s own bounds for comparisons.
- `detail.links` lists historical impact and general links, including tsunami bulletins, regardless of the `tsunami` flag. The server never fetches them. `version_updated` dates the link product. Check [tsunami.gov](https://www.tsunami.gov/) for current alerts.
- `detail.finite_fault` and `other_models[]` can carry each model’s `magnitude`, `magnitude_type`, `review_status`, `top_depth_km`, `segments[]` and `model_url`. Segment positions preserve gaps up to the last reported field within the declared segment count and property count. `plane_length_km` and `plane_width_km` describe the first segment’s model grid. The grid and model top do not establish rupture extent. `max_slip_m` is peak displacement on one modeled patch, shown only for models updated on or after 2019-02-22 UTC because older values can disagree with the model file.
- EMSC returns a normalized event with available `emsc_felt_reports`, without `detail` or `associated_ids`. Only `moment_tensors` is available through `include` on EMSC. USGS supports all the groups below.

  | Group | Source | Extra requests |
  |:---|:---|:---|
  | `origins` | Every `origin` product in the event response, preferred first. `event_id` combines the network and event code when both are available. Rows carry `magnitude_error` where published. Nearest-station distances and location errors that `at` (tsunami warning center) origins publish as placeholders are omitted; other networks' zeros are kept | None |
  | `magnitudes` | Event-level magnitudes from the preferred `phase-data` product's QuakeML, with a station count, `uncertainty`, and `confidence_level` (percent) where published | One, shared with `arrivals` |
  | `moment_tensors` | All contributed solutions, preferred first, with available source, magnitude, centroid depth, scalar moment, double-couple share and nodal planes. EMSC reports `percent_double_couple` as a fraction. | None on USGS, one on EMSC |
  | `arrivals` | Every phase arrival of that document's preferred origin, joined to its pick and sorted nearest first | One, shared with `magnitudes` |
  | `aftershock_forecast` | USGS probabilities and expected counts by window and magnitude, including the chance of an aftershock as large as the mainshock. When available, pass the revision’s `region` fields to `earthquake_count_events` with the window’s `start` and `end` as `start_time` and `end_time` and the bin threshold as `min_magnitude`. Published observations give the counts available when the model ran. `forecast_version` selects the preferred forecast (`latest`, default), the earliest (`first`), or the chronological history (`all`, in `aftershock_forecasts`). | One forecast download per selected version. Historical selection also reads the version list, shared with historical PAGER. |
  | `pager` | Fatality and economic-loss alerts, probability brackets in deaths and millions of USD, impact statements and exposure by intensity and region. Optional `pager.context` describes regional building vulnerability, past earthquakes and secondary hazards separately from observed impacts. `pager_version` selects preferred estimates (`latest`, default), earliest non-pending estimates (`first`) or a chronological non-deleted `pager_versions` timeline (`all`, including pre-2017 events). | `latest` 2–3, `first` 3–4, `all` one shared history request without estimate downloads |
  | `dyfi_places` | Per-place DYFI intensities from the preferred `dyfi` product's `cdi_zip.txt`: `places[]` sorted stably by descending CDI. `place_count` counts rows and `response_count` sums their reports, including suspect rows. This sum can differ from `detail.dyfi.responses`. Formats international `::` rows as `"City, Region, Country"` and US/PR ZIP rows as `"City, State ZIP"` preserving leading zeros. Unpaged and sizable on widely felt events | One |
  | `summary` | USGS's written summaries (key points, tectonic summary) from every `general-text` product that carries inline text, in USGS order, with each text's `version_updated` and `review_status`. HTML is converted to plain text | None |
  | `city_shaking` | All cities from the preferred PAGER model in descending modeled MMI order, independent of `pager` and `pager_version`. Lists can be large. Zero population means unknown and is omitted. PAGER can lag ShakeMap, and timestamps alone cannot identify the input revision. | One |
  | `shake_alert` | US West Coast post-event summary. Initial message, Wireless Emergency Alerts report and estimated city warning times are distinct. None establishes individual delivery. A `MISSED` product can return metadata alone. | Up to one |

- `forecast_version` requires `aftershock_forecast` and `pager_version` requires `pager` (`invalid_forecast_version` or `invalid_pager_version` otherwise). All USGS groups at `latest` take up to nine requests including the event, before retries. Historical selectors share one metadata lookup.
- `unavailable_includes` identifies missing groups. `not_published` covers missing products, files or inline text. EMSC `origins`, `magnitudes` and `arrivals` return `not_read_from_source` because the server skips EMSC XML. `fetch_failed` means a read or parse failed, including off-origin or redirected USGS downloads. Other groups and the event still return.
- PAGER exposure rows retain the published `country_code` and add `country_name` for `XF` (California), `EU` (Central/Eastern United States), `WU` (Western United States), and `UK` (areas assigned to no country).
- Canonical IDs and aliases match case-insensitively.
- On a deleted USGS event, the tool and event resource return `event_deleted`. When the deleted record is available they include its UTC origin time, coordinates, and published magnitude information, with a search radius and time window for finding a possible replacement.
- `version_updated` dates the product behind each detail group. ShakeMap also reports its revision, review state, and process time when published. PAGER can have a different review state. Ground failure identifies the ShakeMap revision it used and any published rupture-warning flag. Its estimated hazard area and one-standard-deviation range are in km² for both landslides and liquefaction. The `landslide` and `liquefaction` estimates preserve zeros in `aggregate_hazard` and `population` and omit missing or unreadable `hazard_1std` and `population_1std` ranges.
- ShakeMap reports `max_mmi`, `max_pga` (g), and `max_pgv` (cm/s) as the strongest modeled shaking on land, so offshore shaking can be stronger; the event-level `mmi` is the same value. Known legacy encodings are normalized. `code_version` identifies the producer version when published.
- `detail.moment_tensor` can include nodal planes from a standalone `focal-mechanism`. `nodal_planes_from` identifies the product supplying the planes. Tensor metadata comes from the preferred moment tensor when available. USGS `percent_double_couple` retains the published value, usually a 0–1 fraction. Read values above 1 as percentages. Request `moment_tensors` to compare every contributed solution.
- `uncertainty` on a magnitude row is the published uncertainty in magnitude units. One without a `confidence_level` is not directly comparable with one that has it.

---

### `earthquake://feed/{magnitude_tier}/{time_window}` <sub>resource</sub>

- Choose the same magnitude tiers and time windows as `earthquake_get_feed`. All 20 combinations are listed as browsable resources. Both URI templates report `invalid_magnitude_tier` or `invalid_time_window` with the allowed replacements in `error.data.recovery.hint`.
- Returns 100 events per `application/json` page in the compact event projection, plus `totalCount`, `truncated`, `nextCursor`, and `next_uri`. Read `next_uri` verbatim until it is absent. The continuation URI is `earthquake://feed/{magnitude_tier}/{time_window}/page/{cursor}`.
- Each compact row reports the magnitude type and, when published, the event classification (for example, earthquake or quarry blast).
- Feed resources share retained generations with `earthquake_get_feed`. Cache hints are private with zero lifetime because continuation tokens belong to the requesting tenant. Upstream failures classified as `ServiceUnavailable` expose `feed_unavailable`; those classified as `Timeout` expose `feed_timeout`, each with recovery guidance and no captured upstream body. Availability failures preserve numeric HTTP status; HTTP 501 remains non-retryable and points to EMSC search. Other error classes propagate unchanged.

---

### `earthquake://event/{event_id}` <sub>resource</sub>

- Pass a plain USGS ID, a percent-encoded USGS event page URL, or an EMSC unid. The resource returns the same default `event`, optional USGS `detail` and EMSC `feltReportsUnavailable` marker as `earthquake_get_event`. Use the tool for `include` groups.
- Uses that tool's `event_deleted`, `not_found`, `source_unavailable`, and `source_timeout` error contract.

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

USGS/EMSC-specific:

- Type-safe clients for the USGS FDSN/GeoJSON API and the EMSC FDSN-WS API, normalizing both into one shared earthquake domain schema
- Catalog requests retry transient failures with backoff. A dropped connection or HTML in place of a catalog document can be retried. A malformed document fails without a retry.
- EMSC's two-character `evtype` code is decoded against the published event-type/certainty nomenclature into the same vocabulary USGS publishes, so `event_type` carries one meaning across both sources
- USGS-only filters (`alert_level`, `min_felt`, `min_significance`, `min_mmi`, `min_cdi`, `event_type`, `product_type`, `review_status`) are named in `ignoredFilters` when `source=emsc`. On USGS, `event_type="earthquake"` excludes quarry blasts and other non-tectonic records.
- No API key or rate-limit tier required — both USGS and EMSC are fully public, keyless APIs

Agent-friendly output:

- Provenance — `source: "usgs" | "emsc"` on search and count responses, plus `source_catalog`/`auth` fields naming the catalog and authoritative agency, so agents can weigh two independent solutions against each other
- Discriminated output contracts — `event_type` and EMSC's `event_certainty` preserve published classifications, with absent fields remaining unknown; `exceeds_limit`, `countUnavailable`, and `truncated` flags let callers branch on data instead of parsing prose
- Missing values are null or absent, including `tsunami`, `status`, `mmi` and `felt` (always null on EMSC). EMSC felt-report counts remain separate from DYFI.
- Graceful degradation — an upstream rejection surfaces the service's own explanation (offending parameter, accepted format) in the error message instead of a bare status code, a failed follow-up count degrades to `countUnavailable` rather than failing the whole search, and a failed product download lists its `include` groups as `fetch_failed` rather than failing the event lookup

## Getting started

### Public Hosted Instance

A public instance is available at `https://earthquake.caseyjhand.com/mcp` — no installation required. Point any MCP client at it via Streamable HTTP:

```json
{
  "mcpServers": {
    "earthquake-mcp-server": {
      "type": "streamable-http",
      "url": "https://earthquake.caseyjhand.com/mcp"
    }
  }
}
```

### Self-Hosted / Local

Add the following to your MCP client configuration file.

```json
{
  "mcpServers": {
    "earthquake-mcp-server": {
      "type": "stdio",
      "command": "bunx",
      "args": ["@cyanheads/earthquake-mcp-server@latest"],
      "env": {
        "MCP_TRANSPORT_TYPE": "stdio",
        "MCP_LOG_LEVEL": "info"
      }
    }
  }
}
```

Or with npx (no Bun required):

```json
{
  "mcpServers": {
    "earthquake-mcp-server": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@cyanheads/earthquake-mcp-server@latest"],
      "env": {
        "MCP_TRANSPORT_TYPE": "stdio",
        "MCP_LOG_LEVEL": "info"
      }
    }
  }
}
```

Or with Docker:

```json
{
  "mcpServers": {
    "earthquake-mcp-server": {
      "type": "stdio",
      "command": "docker",
      "args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/earthquake-mcp-server:latest"]
    }
  }
}
```

For Streamable HTTP, set the transport and start the server:

```sh
MCP_TRANSPORT_TYPE=http MCP_HTTP_PORT=3010 bun run start:http
# Server listens at http://localhost:3010/mcp
```

### Prerequisites

- [Bun v1.5.0](https://bun.sh/) or higher for development. The published package also runs on Node.js v24 or higher.
- No API keys required — USGS and EMSC data is fully public.

### Installation

1. **Clone the repository:**

```sh
git clone https://github.com/cyanheads/earthquake-mcp-server.git
```

2. **Navigate into the directory:**

```sh
cd earthquake-mcp-server
```

3. **Install dependencies:**

```sh
bun install
```

## Configuration

All configuration is validated at startup via Zod schemas in `src/config/server-config.ts`. Key environment variables:

| Variable | Description | Default |
|:---|:---|:---|
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http` | `stdio` |
| `MCP_HTTP_PORT` | HTTP server port | `3010` |
| `MCP_HTTP_ENDPOINT_PATH` | HTTP path where the MCP server is mounted | `/mcp` |
| `MCP_PUBLIC_URL` | Public HTTP(S) base URL for reverse proxies, without credentials, a query, or a fragment | none |
| `MCP_SESSION_MODE` | HTTP sessions: `stateful`, `stateless`, or `auto` (resolves to stateful). Overrides the `createApp()` declaration; Docker and `.env.example` also pin stateless. | `stateless` (declared in `src/index.ts`) |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth` | `none` |
| `MCP_JWT_EXPECTED_AUDIENCE` | Audience required in JWT mode when set. JWT mode logs a startup warning if this is unset. | none |
| `MCP_JWT_EXPECTED_ISSUER` | Issuer required in JWT mode when set | none |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.) | `info` |
| `MCP_GC_PRESSURE_INTERVAL_MS` | Opt-in Bun-only forced-GC pressure loop (ms). Try `60000` if heap growth is observed under sustained HTTP load. | `0` (disabled) |
| `LOGS_DIR` | Directory for log files on Node.js and Bun. Relative paths resolve from the server's package root. | `<server-package-root>/logs` |
| `LOG_TOOL_FAILURE_PAYLOADS` | Log failed tool arguments and results, redacted by key name. Secrets inside free-form values remain. | `false` |
| `LOG_TOOL_FAILURE_PAYLOAD_MAX_BYTES` | UTF-8 byte cap per logged failure payload | `16384` |
| `STORAGE_PROVIDER_TYPE` | Storage backend: `in-memory`, `filesystem`, `supabase`, `cloudflare-kv/r2/d1` | `in-memory` |
| `USGS_BASE_URL` | USGS API base URL. Override for testing or mirroring. Product files (phase-data QuakeML, aftershock forecast, PAGER estimates and cities, ShakeAlert `summary.json`, DYFI `cdi_zip.txt`) are fetched only on this origin, so a mirror must also serve them, with content URLs rewritten to its origin; otherwise those `include` groups report `fetch_failed`. | `https://earthquake.usgs.gov` |
| `EMSC_BASE_URL` | EMSC origin. Mirrors must serve FDSN queries, `/testimonies-ws/api/search` for felt reports and `/mtws/api/search` for requested tensors. | `https://www.seismicportal.eu` |
| `DEFAULT_LIMIT` | Events `earthquake_search_events` returns when a call omits `limit` (1–1,000) | `15` |
| `EARTHQUAKE_CLAMP_LIMITS` | Clamp a search or feed `limit` above 1,000 to 1,000 with a notice. `false` advertises and enforces a schema maximum of 1,000 instead. | `true` |
| `REQUEST_TIMEOUT_MS` | Initial per-attempt HTTP timeout in milliseconds (1,000–120,000). Every feed, search, count, and event call runs under one 50-second total deadline across its requests and retries. Automatic EMSC felt-report requests share one `REQUEST_TIMEOUT_MS` budget within that deadline, including backoff. On feed and FDSN search, count and origin-time requests, a retry immediately after a local request timeout expands to the remaining call deadline. | `10000` |
| `OTEL_ENABLED` | Enable OpenTelemetry | `false` |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Base URL for traces (`/v1/traces`) and metrics (`/v1/metrics`); signal-specific endpoint variables override it | none |
| `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` | Opt-in OTLP log endpoint, used as-is; the base URL never enables logs | none |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

Empty values and unsubstituted whole-value `${…}` placeholders use the defaults. See [`.env.example`](./.env.example) for optional overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

- **Build and run the production version**:

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:http
  # or
  bun run start:stdio
  ```

- **Run checks and tests**:
  ```sh
  bun run devcheck  # Lints, formats, type-checks, and more
  bun run test      # Runs the test suite
  ```

### Docker

```sh
docker build -t earthquake-mcp-server .
docker run --rm -p 3010:3010 earthquake-mcp-server
```

The Dockerfile defaults to HTTP transport, stateless session mode, and logs to `/var/log/earthquake-mcp-server`. OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/mcp-server/tools` | Tool definitions (`*.tool.ts`). Four tools across USGS and EMSC. |
| `src/mcp-server/resources` | Feed, feed continuation, and event resources. |
| `src/services/feed-snapshots.ts` | Tenant-scoped serialized feed retention with bounded payload and metadata accounting. |
| `src/services/usgs` | USGS feeds, FDSN queries, event URL parsing and product projections, including PAGER cities and ShakeAlert summaries. |
| `src/services/emsc` | EMSC FDSN queries, felt-report counts and moment tensors. |
| `src/services/origin-times.ts` | FDSN text reader for calendar counts on both catalogs. |
| `src/config` | Server-specific environment variable parsing and validation with Zod. |
| `tests/` | Unit and integration tests, mirroring the `src/` structure. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for logging, `ctx.state` for storage
- Register new tools and resources in the `createApp()` arrays
- Validate upstream data, normalize to domain types, and preserve missing values rather than inventing facts

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.

# Changelog

All notable changes to this project. Each entry links to its full per-version file in [changelog/](changelog/).

## [0.6.2](changelog/0.6.x/0.6.2.md) — 2026-12-28

Count earthquakes by UTC day, month or year, compare EMSC felt reports and moment tensors, and inspect USGS city shaking and ShakeAlert summaries.

## [0.6.1](changelog/0.6.x/0.6.1.md) — 2026-12-25

USGS event details preserve literal CDATA and keep finite-fault segment numbering without trailing gaps.

## [0.6.0](changelog/0.6.x/0.6.0.md) — 2026-12-17 · ⚠️ Breaking

earthquake_get_event returns USGS's event notices and observed casualties and damage, a summary include, every moment tensor, each finite-fault segment and further models, and magnitude uncertainty. Finite-fault plane fields are renamed.

## [0.5.5](changelog/0.5.x/0.5.5.md) — 2026-12-15

Search and count can filter events by catalog update time. Each USGS aftershock forecast revision can supply its own search circle.

## [0.5.4](changelog/0.5.x/0.5.4.md) — 2026-12-10

Compare USGS aftershock forecast revisions and see when the products behind an earthquake's details were updated.

## [0.5.3](changelog/0.5.x/0.5.3.md) — 2026-12-05

Accept USGS event page URLs, add DYFI per-place intensities, ground-failure estimates, and PAGER version history, expand timeout retries, and sync mcp-ts-core 0.13.26.

## [0.5.2](changelog/0.5.x/0.5.2.md) — 2026-11-13

Normalize ShakeMap maxima and preserve literal earthquake detail text.

## [0.5.1](changelog/0.5.x/0.5.1.md) — 2026-11-03

Opt-in PAGER loss estimates on earthquake_get_event, min_mmi and min_cdi intensity filters, and a notice naming unlisted type values on zero results; malformed or incomplete upstream records now fail in one request as source_unavailable or feed_unavailable, without parser text or invented values.

## [0.5.0](changelog/0.5.x/0.5.0.md) — 2026-10-28

Opt-in USGS origins, magnitudes, phase arrivals, and aftershock forecasts on earthquake_get_event; EMSC IDs resolve there too; search and feed pages return exactly limit events; the server publishes an earthquake-guide skill.

## [0.4.1](changelog/0.4.x/0.4.1.md) — 2026-10-24

Correct event lookups, query ranges, and paging totals.

## [0.4.0](changelog/0.4.x/0.4.0.md) — 2026-10-18 · ⚠️ Breaking

Bound earthquake result pages and retain feed continuations with explicit event tool names and consistent query dates.

## [0.3.8](changelog/0.3.x/0.3.8.md) — 2026-10-10

Feed and search limits accept numeric strings, optional cursor and max_magnitude nulls are omitted, and tool errors carry request IDs.

## [0.3.7](changelog/0.3.x/0.3.7.md) — 2026-09-26

Framework input recovery and diagnostics updates, with guarded Docker dependency installs.

## [0.3.6](changelog/0.3.x/0.3.6.md) — 2026-09-19 · 🛡️ Security

Adopt mcp-ts-core 0.13.1-0.13.6: linear-time regex hardening, sharper tool-error text, parameter-name alias resolution, and an explicit stateless session-mode declaration.

## [0.3.5](changelog/0.3.x/0.3.5.md) — 2026-09-13 · ⚠️ Breaking

Adopt mcp-ts-core 0.13.0: an upstream 501 reaches the caller as non-retryable with a switch-source hint, an upstream 500 retries, argument rejections carry the structured error envelope, blank and unsubstituted ${…} env values read as unset, and the Bun engines floor rises to >=1.4.0.

## [0.3.4](changelog/0.3.x/0.3.4.md) — 2026-08-25

Adopt mcp-ts-core 0.12.3 and MCP SDK v2: strict tool inputs, JSON Schema 2020-12, protocol revision 2026-07-28 with cache hints, and HTTP session mode settled on stateless.

## [0.3.3](changelog/0.3.x/0.3.3.md) — 2026-08-18

Correct max_pga's unit label, normalize EMSC event classification to USGS's vocabulary, and disclose failed count lookups in earthquake_search.

## [0.3.2](changelog/0.3.x/0.3.2.md) — 2026-08-18

Bounding-box filters, start/end-time validation, alert_level minimum semantics, filter-bound fixes, mcp-ts-core ^0.11.5

## [0.3.1](changelog/0.3.x/0.3.1.md) — 2026-07-26

event_type surfaced on every event and filterable on search/count (USGS-only); earthquake_get_event and its resource return a detail projection of USGS analysis products; an unparseable upstream 4xx gets its own error reason instead of a raw rethrow; get_event declares source_unavailable/source_timeout contracts

## [0.3.0](changelog/0.3.x/0.3.0.md) — 2026-07-26 · ⚠️ Breaking

status and tsunami are now nullable and null for every EMSC event (breaking); EMSC docs/schemas corrected to an independent global catalog; ignoredFilters enrichment and an upstream_rejected error contract on search/count; get_event's not_found now carries a recovery hint; mcp-ts-core ^0.10.17

## [0.2.0](changelog/0.2.x/0.2.0.md) — 2026-07-26 · ⚠️ Breaking

earthquake_get_feed now pages (breaking: count/events scope to the page, not the whole feed); earthquake_search adds offset paging; earthquake_count echoes its resolved window; unreachable query_too_broad contract removed; EMSC 204 zero-match fix; mcp-ts-core ^0.10.16 maintenance

## [0.1.16](changelog/0.1.x/0.1.16.md) — 2026-07-02 · 🛡️ Security

Explicit 30-day start_time default for both sources, nullable magnitude, queryEcho enrichment + real totalCount via FDSN count sub-call, feed_unavailable contract wired; js-yaml advisory cleared

## [0.1.15](changelog/0.1.x/0.1.15.md) — 2026-06-20

Adopt @cyanheads/mcp-ts-core ^0.10.9 — floating-specifier and plugin-marketplace devcheck guards, fresh-scaffold check skips, ctx.content media collector; re-synced skills + devcheck scripts

## [0.1.14](changelog/0.1.x/0.1.14.md) — 2026-06-15

Server-level instructions block in createApp(); plugin/codex manifests show the unscoped earthquake-mcp-server identity while install args stay scoped

## [0.1.13](changelog/0.1.x/0.1.13.md) — 2026-06-12

Adopt @cyanheads/mcp-ts-core ^0.10.6, explicit server identity in createApp(), MCPB bundle agent-doc stripping, Dockerfile healthcheck + version label

## [0.1.12](changelog/0.1.x/0.1.12.md) — 2026-06-04

Fix error classification: validationError for invalid feed params, typed source_unavailable/query_too_broad contracts in search and count tools

## [0.1.11](changelog/0.1.x/0.1.11.md) — 2026-06-02

@cyanheads/mcp-ts-core ^0.9.21 — per-request log context fix, fetchWithTimeout secret scrubbing, withRetry fail-fast; vitest ^4.1.8; release:github script; skill sync

## [0.1.10](changelog/0.1.x/0.1.10.md) — 2026-05-30

enrichment adoption — earthquake_search and earthquake_get_feed surface result totals, truncation, and empty-result guidance via a typed enrichment block

## [0.1.9](changelog/0.1.x/0.1.9.md) — 2026-05-28

mcp-ts-core ^0.9.9 → ^0.9.13: HTTP 413 body cap, session-init gate, quieter client-error logs, landing auth gate; invalid_radius reclassified to ValidationError

## [0.1.8](changelog/0.1.x/0.1.8.md) — 2026-05-24

Code simplification, mcp-ts-core ^0.9.7 → ^0.9.9, error code correction for query_too_broad

## [0.1.7](changelog/0.1.x/0.1.7.md) — 2026-05-24

Fix null depth_km crash on historical events; correct description claiming products metadata

## [0.1.6](changelog/0.1.x/0.1.6.md) — 2026-05-23

Add hosted server endpoint metadata (remotes block, public URL)

## [0.1.5](changelog/0.1.x/0.1.5.md) — 2026-05-23

Metadata alignment: scripts, fields, Dockerfile label, .gitignore/.dockerignore; remove tsx devDependency

## [0.1.4](changelog/0.1.x/0.1.4.md) — 2026-05-23

Sync tagline across all description surfaces; add publish-mcp script

## [0.1.3](changelog/0.1.x/0.1.3.md) — 2026-05-24

Fix earthquake_get_event and event resource not_found path; sync metadata to gold standard

## [0.1.2](changelog/0.1.x/0.1.2.md) — 2026-05-23

Field-test fixes: earthquake_get_event always-not-found, feed description M prefix on string tiers, search truncation signal

## [0.1.1](changelog/0.1.x/0.1.1.md) — 2026-05-23

First functional release — 4 tools and 2 resources for real-time and historical global earthquake data via USGS and EMSC

## [0.1.0](changelog/0.1.x/0.1.0.md) — 2026-05-23

Initial release — USGS and EMSC earthquake data via 4 tools and 2 resources

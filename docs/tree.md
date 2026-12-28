# earthquake-mcp-server - Directory Structure

Generated on: 2026-12-28 13:54:36

```text
earthquake-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   ├── 0.3.x/
│   ├── 0.4.x/
│   ├── 0.5.x/
│   ├── 0.6.x/
│   └── template.md
├── docs/
│   ├── design.md
│   └── idea.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── release-github.ts
│   ├── split-changelog.ts
│   └── tree.ts
├── skills/
│   └── earthquake-guide/
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── mcp-server/
│   │   ├── prompts/
│   │   │   └── definitions/
│   │   ├── resources/
│   │   │   └── definitions/
│   │   │       ├── earthquake-event.resource.ts
│   │   │       └── earthquake-feed.resource.ts
│   │   └── tools/
│   │       ├── definitions/
│   │       │   ├── earthquake-count-events.tool.ts
│   │       │   ├── earthquake-get-event.tool.ts
│   │       │   ├── earthquake-get-feed.tool.ts
│   │       │   └── earthquake-search-events.tool.ts
│   │       ├── count-series.ts
│   │       ├── fdsn-dates.ts
│   │       ├── fdsn-error.ts
│   │       ├── limit-clamp.ts
│   │       ├── query-params.ts
│   │       ├── schemas.ts
│   │       └── vocabulary-notice.ts
│   ├── services/
│   │   ├── emsc/
│   │   │   ├── emsc-products.ts
│   │   │   └── emsc-service.ts
│   │   ├── usgs/
│   │   │   ├── aftershock-forecast.ts
│   │   │   ├── city-shaking.ts
│   │   │   ├── deleted-event.ts
│   │   │   ├── dyfi-places.ts
│   │   │   ├── event-id.ts
│   │   │   ├── event-includes.ts
│   │   │   ├── moment-tensor.ts
│   │   │   ├── pager-estimates.ts
│   │   │   ├── product-fields.ts
│   │   │   ├── quakeml.ts
│   │   │   ├── shake-alert.ts
│   │   │   ├── shakemap-maxima.ts
│   │   │   ├── text-products.ts
│   │   │   ├── types.ts
│   │   │   └── usgs-service.ts
│   │   ├── feed-snapshots.ts
│   │   ├── origin-times.ts
│   │   └── upstream-call.ts
│   └── index.ts
├── tests/
│   ├── config/
│   │   └── server-config.test.ts
│   ├── fixtures/
│   │   ├── emsc/
│   │   │   ├── 19980101_0000021.json
│   │   │   ├── 20190706_0000043.json
│   │   │   └── 20190706_0000043.search.json
│   │   └── usgs/
│   │       ├── ak20419010.phase-data.xml
│   │       ├── aka2026viylbm.phase-data.xml
│   │       ├── aka2026ycqcxo.detail.json
│   │       ├── aka2026ycqcxo.phase-data.xml
│   │       ├── application.json
│   │       ├── ci38457511.detail.json
│   │       ├── ci38457511.phase-data.xml
│   │       ├── ci41567984.detail.json
│   │       ├── ci41567984.phase-data.xml
│   │       ├── ci41584968.cdi_zip.txt
│   │       ├── nc72282711.detail.json
│   │       ├── nc72282711.moment-tensors.detail.json
│   │       ├── nc75458907.detail.json
│   │       ├── nc75458907.forecast.json
│   │       ├── nn00914068.shake-alert.json
│   │       ├── us10003re5.detail.json
│   │       ├── us1000778i.detail.json
│   │       ├── us6000m0xl.phase-data.xml
│   │       ├── us6000m0yg.detail.json
│   │       ├── us6000m0yg.phase-data.xml
│   │       ├── us6000qw60.detail.json
│   │       ├── us6000qw60.forecast.json
│   │       ├── us6000slss.detail.json
│   │       ├── us6000t7zp.detail.json
│   │       ├── us6000t7zp.text-products.detail.json
│   │       ├── us6000tjl2.superseded.json
│   │       ├── us6000tjl2.v7-first.alerts.json
│   │       ├── us6000tjl2.v7-first.exposures.json
│   │       ├── us6000u18k.cdi_zip.txt
│   │       ├── us6000u18k.detail.json
│   │       ├── us6000u18k.forecast.json
│   │       ├── us6000u18k.impact-text.json
│   │       ├── us6000u18k.pager.alerts.json
│   │       ├── us6000u18k.pager.cities.json
│   │       ├── us6000u18k.pager.comments.json
│   │       ├── us6000u18k.pager.exposures.json
│   │       ├── us6000u214.pager.alerts.json
│   │       ├── us6000u214.pager.comments.json
│   │       ├── us6000u214.pager.exposures.json
│   │       ├── us6000ud6h.detail.json
│   │       ├── us7000pcdl.detail.json
│   │       ├── us7000ttxz.search.json
│   │       └── us7000tumt.detail.json
│   ├── helpers/
│   │   └── usgs-fetch-stub.ts
│   ├── prompts/
│   ├── resources/
│   │   ├── earthquake-event-edge-cases.resource.test.ts
│   │   ├── earthquake-event.resource.test.ts
│   │   ├── earthquake-feed-edge-cases.resource.test.ts
│   │   └── earthquake-feed.resource.test.ts
│   ├── scripts/
│   │   └── bundle-agent-docs.test.ts
│   ├── services/
│   │   ├── cancellation.test.ts
│   │   ├── dyfi-places.test.ts
│   │   ├── emsc-products.test.ts
│   │   ├── emsc-service.test.ts
│   │   ├── event-includes.test.ts
│   │   ├── feed-snapshots.test.ts
│   │   ├── moment-tensor.test.ts
│   │   ├── shake-alert.test.ts
│   │   ├── text-products.test.ts
│   │   ├── upstream-call.test.ts
│   │   └── usgs-service.test.ts
│   └── tools/
│       ├── advertised-wire-contract.test.ts
│       ├── count-intervals.test.ts
│       ├── date-midnight-contract.test.ts
│       ├── earthquake-count-events-edge-cases.test.ts
│       ├── earthquake-count-events.tool.test.ts
│       ├── earthquake-event-products-wire.test.ts
│       ├── earthquake-get-event-edge-cases.test.ts
│       ├── earthquake-get-event-wire.test.ts
│       ├── earthquake-get-event.tool.test.ts
│       ├── earthquake-get-feed-edge-cases.test.ts
│       ├── earthquake-get-feed.tool.test.ts
│       ├── earthquake-search-events-edge-cases.test.ts
│       ├── earthquake-search-events.tool.test.ts
│       ├── emsc-enrichment.test.ts
│       ├── fdsn-error.test.ts
│       ├── feed-retention.test.ts
│       ├── form-inputs.test.ts
│       ├── limit-clamp.test.ts
│       ├── paging-wire.test.ts
│       ├── query-params.test.ts
│       ├── schemas.test.ts
│       ├── shared-filter-surface.test.ts
│       ├── timeout-contract.test.ts
│       └── upstream-retry-contract.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CITATION.cff
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._

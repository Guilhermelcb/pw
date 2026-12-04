# v0.8.0 report: historical acceptance and multiplayer foundation

This release has two parts developed on separate branches and merged here: acceptance of the Japan 1941 scenario (`codex/japan-1941-acceptance`) and the shared-campaign backend (`codex/v0.8.0-multiplayer`). Both started as partial work by another agent and were completed and validated together.

## Part A: Japan 1941 acceptance

**Implemented.**
- An OOB review with owner decisions in the [acceptance review](../scenarios/japan-oob/ACCEPTANCE.md). It traces the 1,322 versus 1,509 aircraft difference (+187) to the Southern Expeditionary Army, at source rows 85–89 (+6), 94 and 98–122 (+434), and 84–85, 90, 94 and 123 (−253). It also lists the 30 equipment discrepancies, the 18 unknown direct personnel rows and the 8 untyped aviation rows. Source quantities are unchanged, and both aircraft totals are preserved.
- Evidence records for all 22 aircraft templates: manufacturer, variant and role, with references. Period speed estimates exist for two exact models, marked provisional with their original units and altitudes. All other performance values remain unknown.
- Eight optional ground mobility profiles, from infantry to fortress and garrison, with period evidence kept separate from game values. Only two provisional road speeds are set, and no profile is assigned to an OOB unit.
- The inspector shows imported deployment labels, inherited locations and coordinate precision separately from the current position, so representative offsets cannot be mistaken for verified positions. The review documents a correction workflow.
- Dense counters show a count badge. Clicking a stack lists every member for direct selection, and repeated clicks still cycle. Antimeridian spellings share one stack. Coordinates are unchanged.
- Fix: an installation whose region changes after a boundary edit keeps its own clock, so stationary consumption is not charged twice. A regression test covers partial and combined advancement.

**Tests.** `tests/unit/japan-acceptance.test.ts` (8 tests on the real scenario) and `tests/browser/japan-acceptance.spec.ts` (duplicate, hierarchy, dense stack selection, advancement, undo and redo, reload, export and reimport). The review records the data that blocks operational execution: no road or railway geometry, no assigned mobility profiles, no theatre terrain, 20 templates without cruise speed and no resource inventories.

**Benchmarks.** See the [acceptance review](../scenarios/japan-oob/ACCEPTANCE.md#benchmarks). Parsing and validating the 832 records takes 20 ms, and opening the scenario in the browser takes under 1 s. Advancing 100 marching formations takes 80 ms per 6-hour preview, which is no slower per formation than the fictional benchmark. No optimization was needed.

## Part B: shared campaigns

**Implemented.** `apps/server` (Fastify, PostgreSQL, Discord OAuth2 with PKCE), granular row persistence with revision history, server-validated operations that reuse the domain engine, two-step server advancement, SSE synchronization with replay and reset, and a shared-mode client. Administrator and member roles, and administrator-only or unrestricted testing visibility, are enforced in SQL. See [shared campaigns](MULTIPLAYER.md) and [deployment](DEPLOYMENT.md).

**Tests.** 15 server tests: authentication, membership and visibility, invalid and stale edits, simultaneous edits, atomic advancement with competing previews, replay, SSE resume after a disconnect, Japan import and local-mode export, restart recovery and rollback. A Playwright demonstration opens two signed-in browsers on a copy of the Japan scenario. It covers a live edit, rejection of the other administrator's stale edit, movement-order synchronization, offline recovery of a missed advancement and a portable export.

**40-client benchmark** (`pnpm --dir apps/server benchmark`, embedded PGlite, Apple M5):

| Measure | Result |
| --- | ---: |
| Import the Japan scenario | 165–215 ms |
| 40 concurrent snapshot loads (2.9 MB each), p50 / p95 | 580–680 / 960–1,090 ms |
| Edit, uncontended p50 | 80 ms |
| Edit with 4 concurrent administrators, p50 / p95 | 315 / 410–490 ms |
| Advancement preview / confirm | 30 / 90 ms |
| Request to delivery at all 40 clients, p50 / p95 | 306 / 350 ms |

## Integration

The shared mode imports, stores and exports the same portable scenario, including the Japan scenario and its new evidence fields, without a backend-specific military model. The schema version is unchanged, so no migration is needed. The full suite passed on the merged branch: typecheck, lint, 186 unit tests, 15 server tests, the production build, 34 browser tests, the two-browser demonstration, the offline build and 19 offline tests.

## Limitations and open items

- Aircraft performance (range, radius, endurance, fuel, runway, payload) is still unknown for every template. The two speed estimates are provisional.
- Docker, the Compose file and a real PostgreSQL server were not run here, because neither Docker nor PostgreSQL is installed on this machine. Server tests use PGlite, which is PostgreSQL compiled to WebAssembly. Discord sign-in is covered by tests with a mocked Discord API, not against the live service.
- Hosted CI has not run. Nothing was pushed, as AGENTS.md requires.

## Decisions made without owner guidance

- The server bundles its dependencies with esbuild, because Turf 6.5 cannot be imported by Node's ESM loader.
- Advancement previews live in server memory for five minutes, which assumes a single server process.
- The two-browser demonstration uses a loopback-only server with fictional sessions instead of Discord.
- The benchmark uses a fictional benchmark-only mobility profile and approved provisional speeds. These values exist only in the benchmark's copy.
- The browser test clicks a geographic coordinate by calibrating against the pointer readout, so that panel padding does not affect it.

# v0.8.1 report: gameplay usability, administrative tools and deployment

Branch `claude/v0.8.1-admin-deploy`, from v0.8.0 (`492a233`). Developed in its own worktree, separate from v0.9.0. Nothing is pushed or deployed.

## Delivered

**Playable Japan scenario.** [`japan-1941-12-08.playable.scenario.json`](../scenarios/japan-oob/PLAYABLE.md) is a copy of the 832-record scenario with unchanged source quantities, roads, railways and rivers for six operational regions, the existing analytical terrain datasets and three added test clock regions. All gameplay values come from one replaceable package, [`provisional-gameplay.json`](../scenarios/japan-oob/provisional-gameplay.json). It provides three mobility profiles, six ground templates with supply and fuel capacities and consumption, aircraft performance and fuel use for every Ki-series type, 80% aircraft availability, an airfield capability with fuel stocks for every airbase, and full initial inventories. The package is applied, replaced in place or removed by one domain operation (`packages/domain/military/gameplay.ts`) from the gameplay panel, locally or in shared mode, without rebuilding the scenario. It never overwrites source values. Replacing it keeps campaign state unless the administrator resets it.

**Bulk administrative editing** (`packages/domain/military/bulk.ts`, `apps/web/src/military/bulk-panel.tsx`):
- **Selection.** Checked records, a filter (kind, faction, echelon, command, status, name) and branches. A branch follows either organizational descendants (administrative, operational or command hierarchy) or physically attached participants, and the two are reported separately.
- **Changes.** Template or ship class, mobility profile, resource consumption profile, inventories (set, add, fill to the effective capacity, unknown), aircraft availability, unit status, and the administrative parent, operational attachment and command.
- **Preview.** Lists every affected record with before and after values and the reason any record is skipped.
- **Apply.** Validated and atomic, with one journal event naming the change. Locally it is one undo step. In shared mode it is one server revision, refused if any previewed record changed in the meantime.

**Shared administration.** The server gains 29 operations (37 in total), each reusing the domain function local mode uses and checking the revision it was based on. They cover record deletion, attachment and detachment, repositioning, command reassignment, bulk edits, the gameplay package, feature deletion and GeoJSON import, layers, datasets, mobility profiles, regions, departures, movement start, interruption, resumption, cancellation and assumptions, air mission cancellation, recall, recovery and outcome, airfield condition and replenishment. They join the existing record, feature, order, assessment, schedule, air mission, inventory and infrastructure-condition operations. Infrastructure damage and repair use the existing condition operation. The shared interface has an **Administration** tab (bulk edit, gameplay package, layers and GIS import, change history) and record, movement and air controls in their panels. See [shared campaigns](MULTIPLAYER.md#administration-v081).

**Server-side reversal.** Each commit stores the inverse of the rows and fields it changed (migration `0002_change_reversal.sql`). `POST /campaigns/:id/revert` applies it as a new, validated, journalled `Undo` revision. It is refused when a later change touched the same records and names those revisions. A reversal can itself be reversed. No client snapshot is ever written back.

**Usability.**
- **Search.** A **Find military unit** search on the map in local mode. Shared mode gains kind, faction and echelon filters and search across names, designations, source IDs, commands and factions.
- **Hierarchy.** The unit inspector shows the organizational breadcrumb when a unit is selected from the map, so any ancestor is one click away.
- **Bulk editing.** Checked records go to bulk edit in one click.
- **Diagnostics.** Route, assessment, execution and air mission diagnostics now show a corrective action under the problem (`packages/domain/diagnostics.ts`).
- **Unchanged.** Exact coordinates, layered counters, stack lists, labels, highlighting and semantic zoom behave as before.

**Deployment.** `render.yaml` defines a free Docker web service with a `/health` check, `0.0.0.0` binding, the platform port, migrations on start and a heap cap, plus a free PostgreSQL 17 database. Secrets are entered in the dashboard. The documented topology keeps the API on the frontend's origin through a Vercel rewrite (`tools/deploy/vercel-api-rewrite.mjs`), so cookies are first-party and Discord returns to the frontend. CI now runs the server tests and the production validation against a PostgreSQL service. [Deployment](DEPLOYMENT.md) has the setup steps, the free-tier limits and the backup and restore commands.

## Fixed along the way

- **Tiled terrain refused on import.** Shared mode refused to import scenarios using the bundled tiled terrain datasets: the path check rejected `{column}` directories. Manifests may now template tile directories; asset reads still resolve inside the deployment directory.
- **Event streams dropped on large changes.** An event stream was closed whenever one change filled the socket buffer (any large bulk edit or advancement), forcing a reconnect. The stream now waits for the buffer to drain.
- **Bulk fill ignored template capacity.** Bulk "fill to capacity" ignored capacities inherited from templates.

## Validation

All checks passed:

| Check | Result |
| --- | --- |
| Typecheck and lint | Passed |
| Unit tests | 197 passed |
| Server tests on PGlite | 19 passed |
| Server tests on PostgreSQL 17.12 | 19 passed |
| Production build | Passed |
| Browser tests | 35 passed |
| Two-browser shared tests | 2 passed |
| Offline and standalone build | Rebuilt |
| Offline tests | 19 passed |

New tests:
- `tests/unit/gameplay.test.ts`, which covers the package and bulk editing.
- `tests/unit/playable-operations.test.ts`, which runs a ground march, an air mission and replenishment on the playable file, and checks that every diagnostic has a corrective action.
- `apps/server/tests/admin.test.ts`, which covers bulk edits, structural edits, layer revision checks, reversal conflicts and redo, and terrain manifests.
- `tests/browser/bulk-admin.spec.ts`, which covers map search, breadcrumb, bulk preview and apply, the journal and undo.
- A second two-browser test, in which a bulk edit and its server-side reversal reach the other browser.

**Production validation** (`apps/server/tools/validate-production.mjs`, real PostgreSQL 17.12, production entry point `dist/index.js`, playable scenario) passed:
- Migrations ran twice without error.
- Health check, and import of 839 records and 2,799 features.
- Snapshot round trip.
- Concurrent edits: two edits to the same record gave 200 and 409; two edits to different records both gave 200.
- Bulk edit of 74 divisions, and its reversal.
- Preview and confirm of a 6-hour advancement; a second confirm of the same preview gave 409.
- An event stream delivered every revision.
- `SIGKILL` and restart with identical state and history.
- `pg_dump` and `pg_restore` into a new database with an identical export.

## Benchmarks

Apple M5, Node 24. Timings vary by up to two times between runs, because other work was running on the machine.

| Playable scenario, production server and PostgreSQL | Result |
| --- | ---: |
| Cold start: migrations / healthy | 85–222 ms / 207–406 ms |
| Import (5.4 MB portable file) | 390–918 ms |
| Snapshot load, single client | 62–138 ms |
| Bulk edit, 74 records / reversal | 179–380 / 247–590 ms |
| Advancement preview / confirm, 6 h | 263–528 / 287–547 ms |
| `pg_dump` / `pg_restore` (740 KB dump) | 424–704 / 218–359 ms |
| Server memory (RSS): no heap cap / `--max-old-space-size=192` / `160` | 607 / 371–422 / 383 MiB |

| 40 connected clients, playable scenario, PostgreSQL, clients in the same process | Result |
| --- | ---: |
| 40 concurrent snapshot loads, p50 / p95 | 1.4–2.0 / 2.0–2.9 s |
| Edit, uncontended p50 | 205–360 ms |
| Edit with 4 concurrent administrators, p50 / p95 | 0.8–1.1 / 0.9–2.4 s |
| Request to delivery at all 40 clients, p50 / p95 | 1.0–1.4 / 1.3–2.9 s |

The client side (40 parsers of 5 MB snapshots and event streams) shares one Node thread with the server here, so these are upper bounds for the server.

| Domain steps on the playable scenario | Result |
| --- | ---: |
| Parse and validate the scenario | 214–460 ms |
| Route assessment, 3-leg march | 215–437 ms |
| Advancement preview, 24 h with a march / 12 h with an air mission | 95–352 / 80–175 ms |
| Air mission validation | 4–7 ms |
| Bulk preview / apply, 618 ground units | 23 / 27 ms |

**Optimizations made for demonstrated bottlenecks:**
- **One validation per commit.** Each commit validated the complete campaign twice. That was 70–100 ms of a 270 ms edit; the median uncontended commit fell to about 150 ms in the stage profile.
- **Cached snapshot text.** Snapshot loads reuse the serialized scenario of the latest revision instead of rebuilding a 5 MB document per client; membership is still checked on every request.
- **Stream backpressure.** See the stream fix above.

**Free tier.** Memory fits Render's 512 MB only with the heap cap, which the Blueprint sets. CPU-bound steps (import, advancement, concurrent edits) will be several times slower on a free instance's fraction of a CPU. This was not measured.

## Not done, and blockers

- **No hosted deployment.** No Render, Vercel or Discord credentials were available, so nothing was provisioned and the hosted multiplayer acceptance, live SSE through the Vercel rewrite, hosted cold start and Render CPU and memory were **not** tested. [Deployment](DEPLOYMENT.md#render-free-tier) lists the exact remaining steps and checks.
- **Naval operations.** Not exercised on this scenario: the imported OOB contains army and army air records only. Naval workflows remain covered by the existing sandbox tests.
- **Map responsiveness.** On the 5 MB playable scenario this was not measured separately. The existing Japan browser benchmark (opening about 2 s, stack selection 0.2 s) uses the original file.
- **Shared mode still lacks some local tools.** It has no visual geometry editor (features are edited as GeoJSON text or imported), no form for creating new military records, and no picker for attaching a unit to a formation or for region boundaries. The server operations exist (`military.save` creates, `military.attach`, `region.save`) but have no shared UI yet.

## Provisional assumptions

- Every gameplay value in the package is invented for testing; see [the package description](../scenarios/japan-oob/PLAYABLE.md#the-provisional-gameplay-package).
- Roads, railways and rivers are modern Natural Earth 10m data, simplified and grouped, with condition unknown.
- The three clock regions are test rectangles.

## Decisions made without explicit guidance

- **No new journal event kinds.** The portable format is unchanged (schema version 7), so no migration document was needed. Bulk edits are summarized as "Bulk edit · …", and reversals use `Undo`.
- **Package data lives in record properties.** Gameplay package provenance is kept in `additional.gameplay` instead of a new scenario field, for the same reason.
- **Reversal granularity.** Reversal works on whole revisions and refuses conflicts instead of merging. Journal rows are never removed.
- **Same-origin topology.** The recommended setup is a Vercel rewrite to one origin, rather than an API subdomain, because it needs no custom domain.
- **Heap cap.** The Render Blueprint sets `--max-old-space-size=192` and a pool of 8 connections. `autoDeploy` is off.
- **Playable scenario not in the standalone file.** The standalone HTML does not embed the 5 MB playable scenario; it is imported instead.

## Merge notes for v0.9.0

v0.8.1 touches the shared server as follows. It does not change `pa_memberships`, `pa_membership_events`, `pa_campaigns.visibility` or `CampaignRepository.grant`.

- **Migration.** New `0002_change_reversal.sql` adds `inverse`, `touched`, `summary` and `reverted_by` to `pa_campaign_changes`. v0.9.0's `0090_player_participation.sql` should stay after it in the list in `db.ts`.
- **`repository.ts`.** `mutate` now delegates to `commitRows`, which also writes the inverse. There are new `revert`, `history` and `snapshotJSON` methods (a per-campaign cache of the serialized latest revision).
- **`app.ts`.** New `POST /campaigns/:id/revert` and `GET /campaigns/:id/history`. `GET /campaigns/:id` now returns `snapshotJSON`; v0.9.0's restricted views must bypass or key this cache per view. The SSE handler handles backpressure (`backpressure()` and the `draining` state) instead of closing.
- **`operations.ts`.** The operation schema has 29 new kinds. `finalizeChange` no longer calls `parseScenario`; the repository validates once.
- **`terrain.ts`.** Manifest URLs may template tile directories.

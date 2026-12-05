# v0.9.1 report, Thread C: deployment and multiplayer acceptance

Branch `claude/v0.9.1-deploy-acceptance`, from main at `14ef0e2` (v0.9.0, PR #12). Main's latest GitHub Actions run was green when work started.

**Nothing is deployed.** No Render, Vercel or Discord credentials were available, so no hosted test, real Discord sign-in or hosted human playtest has taken place. Everything below ran in a cloud Linux container (4 cores, Node 22 for tools, the production image on Node 24) against real PostgreSQL 16 and 17. The production image ran in Docker with CPU and memory limits matching hosting plans.

## Implemented

- **Write queue per campaign** (`apps/server/src/app.ts`). Writes to one campaign run one at a time in the process. PostgreSQL already serialized them on the campaign row lock, but at 0.1 CPU a burst of 30 player orders held every pooled connection while waiting for that lock. Pool acquisition then timed out and requests failed with `500`. Queued in the process, a write holds a connection only while it runs, so reads and streams keep working during a burst.
- **Stream checks** (`app.ts`). Open event streams used to poll the database every 2 seconds (two queries per stream). Every commit, reversal and now sign-out wakes streams immediately, so polling only covers session expiry. It now runs every 15 seconds, together with the heartbeat. Forty idle streams went from about 0.11 to 0.02 CPU cores. Signing out now closes that session's streams at once (new test).
- **Shutdown with open streams** (`app.ts`). `forceCloseConnections` lets `app.close()` finish while streams are open. Without it, the existing `streams committed changes and resumes from Last-Event-ID` test timed out in `afterEach` on PGlite in this environment (Thread B saw the same), and a graceful restart could wait on lingering connections.
- **Overload answers** (`app.ts`, `db.ts`). A connection-pool timeout now returns `503 temporarily_unavailable` ("The server is busy. Try again in a moment.") instead of a generic `500`. The pool waits up to 15 seconds instead of 5.
- **Quadratic cost in order approval** (`packages/domain/campaign/clocks.ts`). `physicalRoot` rebuilt a map of every record on each call, and `reassignRegions` calls it for every clock root during approval. The index is now cached per records array, like `resolvePoses` already does. A 30-order batch review on the 2,202-record campaign dropped from 5.3 s to 0.8 s (preview) on an unthrottled host, and advancement previews from 301 to 86 ms. No behaviour changed: the 203 unit tests pass.
- **Smaller server image** (`apps/server/package.json`, `Dockerfile`). The build now bundles `pg` (only `pg-native` stays external), so the runtime image needs no `node_modules`. The image went from 621 MB to 342 MB. Verified in production mode: migrations, `/health`, `__Host-` secure cookies and the PKCE redirect to Discord.
- **No CDN caching of API responses** (`tools/deploy/vercel-api-rewrite.mjs`). Vercel now caches external rewrites when the upstream allows it (the default for projects created since April 2026). The API already sends `no-store`. The tool also adds `x-vercel-enable-rewrite-caching: 0` for `/api/v1/*`, so a per-player response can never be served to someone else.
- **Load test** (`apps/server/tools/load-test.mjs`). Forty signed-in clients run against any running server: local, a container or the hosted deployment through the Vercel rewrite. The run covers mixed permissions, streams, concurrent edits, player orders and batch review, bulk edit and reversal, advancement, a reconnection storm, idle cost and revocation. It reports what it measured even when it fails.
- **Production validation** (`apps/server/tools/validate-production.mjs`). It now also adds a player with a faction and a record grant, submits and approves an order, and checks that the following are identical after `pg_dump` / `pg_restore`:
  - memberships and the membership journal
  - sessions
  - the change history
  - participation records
  - the player's filtered view
- **Documentation** ([deployment](DEPLOYMENT.md)): measured capacity, CDN caching, request size through the rewrite, a 12-step hosted acceptance checklist, and how to measure a hosted deployment.

## Tests actually executed

| Check | Result |
| --- | --- |
| `pnpm typecheck`, `pnpm lint` | Pass |
| `pnpm test` (unit) | 203 passed |
| Server tests on PGlite (`pnpm test:server`) and on PostgreSQL 16 (`ATLAS_TEST_DATABASE_URL`) | 29 passed each (28 existing, 1 new) |
| `validate-production.mjs`, playable scenario (839 records, 2,799 features) and joint scenario (2,202 records), PostgreSQL 16 | Pass, including the new participation restore check |
| `pnpm test:shared` (browser sessions: two administrators, and four players on opposing sides) with the demo server on PostgreSQL 16 | 3 passed |
| `pnpm test:e2e` (browser) | 35 passed |
| `pnpm build`, `pnpm build:offline` (standalone HTML), `pnpm test:offline` | Pass, 19 offline tests |
| Production image in Docker, PostgreSQL 17 in 256 MB, load test at 0.1, 0.5 and 1 CPU | Pass at every size after the fixes; failed with `500` at 0.1 CPU before them |

The browser exercise (`tests/shared/players.spec.ts`) is automated, not human playtesting. It covers the following on one campaign:

- an umpire and an assistant administrator, and players on opposing sides with restricted intelligence
- a ground movement plotted on the map, and an air mission
- review-queue approval, manual adjudication with a disclosure for each side, and regional advancement
- the umpire's preview of a player's view

The load test adds, against the production image:

- 30 players across 4 factions, plus observers
- batch approval, a bulk edit and its reversal
- reconnection with `Last-Event-ID`
- revocation of a connected player, whose campaign then answers exactly like a missing one

## Benchmarks

**Method.** The production image ran under `docker run --cpus=<n> --memory=512m` with `NODE_OPTIONS=--max-old-space-size=192` and `ATLAS_DB_POOL_MAX=8`, as in the Blueprint. PostgreSQL 17 ran in a 256 MB container, the size of Render's free database. The load test ran on the same host, outside the limits. The data was the joint December 1941 campaign (2,202 records) in restricted mode, with 40 clients:

- an owner
- 3 administrators
- 30 players spread over the 4 factions, each with a grant on one formation (views of 168–728 KiB, 301–1,415 records)
- 6 observers

Each client holds an event stream. Memory and CPU are sampled from `docker stats`. Render does not publish the free instance's CPU share on its pricing page; 0.1 CPU is its documented historical figure and should be confirmed on the live service. 0.5 CPU is the size of the paid Starter instance.

| Measurement | 0.1 CPU (Render free) | 0.5 CPU (Starter size) | 1 CPU |
| --- | --- | --- | --- |
| Import (2,202 records) | 6,342 ms | 1,350 ms | 749 ms |
| 69 membership and grant operations, one at a time | 2,946 ms each | 621 ms each | 291 ms each |
| 40 concurrent snapshot loads, p50 / p95 | 7,391 / 12,287 ms | 1,098 / 1,980 ms | 958 / 1,207 ms |
| 20 edits by 4 concurrent administrators, p50 / p95 | 30,900 / 43,693 ms | 6,462 / 8,288 ms | 2,646 / 2,876 ms |
| Edit request to delivery at the clients, p50 / p95 | 43,202 / 53,802 ms | 8,727 / 10,604 ms | 3,695 / 4,042 ms |
| 30 simultaneous player orders, p50 / p95 | 131,900 / 250,694 ms | 23,355 / 39,561 ms | 11,634 / 19,698 ms |
| Batch review of 30 orders, preview / confirm | 33,695 / 24,717 ms | 6,466 / 2,746 ms | 3,045 / 1,600 ms |
| Bulk edit of 127 divisions / reversal | 6,739 / 16,104 ms | 776 / 3,199 ms | 381 / 1,461 ms |
| Advancement preview / confirm / delivery p95 | 2,600 / 5,698 / 15,300 ms | 302 / 1,392 / 1,570 ms | 930 / 590 / 1,509 ms |
| Reconnection of all 40 streams | 10,004 ms | 1,500 ms | 825 ms |
| Revoked player's stream closed after | 5,098 ms | 1,081 ms | 403 ms |
| Peak memory | 228 MiB | 229 MiB | 242 MiB |
| CPU with 40 idle streams | 0.02 cores | 0.06 cores | 0.02 cores |
| Cold start including migrations | 4.5 s | 1.0 s | 0.5 s |

A second 1 CPU run matched within 10%. On an unthrottled host core, a single uncontended edit takes about 120 ms. With the 2-second stream polling and before the region-index fix, the 1 CPU container took 26 s to preview a 30-order batch review. Bursts of player orders take longer with the write queue than without it (5.4 s p50 at 1 CPU before). The likely reason, not measured separately, is that stream wake-ups now get database connections between writes and rebuild player views during the burst, instead of waiting until all writes have finished. Without the queue, the same burst failed at 0.1 CPU.

**Where the time goes** (CPU profile, unthrottled): per write, full validation of the campaign (about 40% of commit time), cloning and loading every row, and the immutability check of submission history. After each write, every connected player's restricted view is rebuilt and compared (about 25% of all CPU). These are deliberate integrity and security properties. Changing them is a design decision for the owner and Thread A, not a deployment fix.

**Conclusion.** The free Render instance runs the application correctly and has memory to spare. Its CPU is far too small for a 40-client session on the joint roster: an edit takes about 30 seconds and a burst of orders several minutes. It is adequate for setting up campaigns, rehearsals and a handful of clients. A 40-player session needs about one CPU core (1 to 4 s per edit) or a larger instance. On Render that means a paid plan, which is the owner's decision. The free database also expires after 30 days.

## Remaining limitations

- No hosted verification of anything: Discord sign-in, `Secure` cookies through Vercel, SSE through Vercel's external rewrite, cold starts, whether an open stream keeps a free instance awake, or Render's actual CPU share.
- Scenario imports send 5.2–5.9 MB in one request. Vercel documents body limits for its functions but not for external rewrites. If the import fails with `413` through the frontend, [the deployment guide](DEPLOYMENT.md) gives a direct import command.
- The local runs have no network latency between client, Vercel and Render. Hosted delivery times will be higher.
- Naval movement orders, intelligence updates and player notifications were not part of the browser exercise on PostgreSQL. They are covered by the server tests (`play.test.ts`), not by a browser session.
- Writes are queued per process, like the advancement previews that already live in memory. The server remains single-instance by design.

## Blockers

- **Render.** An account, and a Blueprint created from the repository with both resources on the Free plan, or a paid plan if a 40-player session is wanted.
- **Vercel.** The frontend project and its URL. Then `node tools/deploy/vercel-api-rewrite.mjs https://<backend>` and a redeploy.
- **Discord.** An application with the redirect `https://<frontend>/api/v1/auth/discord/callback`, its client ID and secret entered in Render, and three or four Discord accounts for the hosted checklist.

## Decisions made without explicit guidance

- In-process serialization of writes per campaign, instead of a larger pool or a longer timeout alone.
- A 15-second stream check interval and immediate wake-up on sign-out.
- Bundling `pg` into the server build and dropping `node_modules` from the image.
- Disabling Vercel rewrite caching for the API, in addition to the existing `no-store`.
- Production validation now creates its test campaign as `restricted` instead of `administrator-only`, so it can add a player. The import round-trip check is unchanged.
- The free-tier conclusion above is based on Render's historical 0.1 CPU figure, measured with Docker CPU quotas.

## Hosted CI status

Main's latest run (`47479990444`, 5 December 04:41 UTC) passed. This branch has not been pushed, so it has no hosted CI run yet.

# Shared campaigns (v0.8.0)

Pacific Atlas runs in two modes from the same frontend and the same domain engine.

- **Local mode** is unchanged: IndexedDB persistence, local editing, the standalone HTML build and no account.
- **Shared mode** (`?mode=shared`) loads campaigns from the backend in `apps/server`. The server stores the authoritative state, validates every change and pushes committed changes to connected browsers.

## Architecture

```
browser (React, MapLibre)  ──HTTPS JSON──▶  Fastify (apps/server)  ──▶  PostgreSQL
        ▲                                       │
        └──────────── SSE /events ◀─────────────┘
```

- `apps/server/src/app.ts` exposes `/api/v1`. `operations.ts` maps each administrative operation onto the existing domain functions: `installRecord`, `saveOrder`, `assessRouteStreamed`, `scheduleDeparture`, `adjustInventory`, `saveMission`, `validateMission`, `scheduleMission`, and the campaign `previewCampaignAdvance` and `commitCampaignAdvance`. There is no separate server implementation of movement, resources or aviation.
- `packages/shared-campaign` holds the wire protocol and the row mapping shared by the client and the server. `splitScenario` turns a portable scenario into metadata plus one row per record in each collection (features, military records, orders, executions, missions, clocks, transfers, schedules and more). `joinScenario` reverses it. `applySharedChange` applies a change to a client copy and keeps untouched collections referentially stable, so the map only refreshes the sources that changed.
- `apps/server/src/repository.ts` stores rows in `pa_campaign_rows`. A commit locks the campaign row, loads the current state, runs the operation, validates the complete result with `parseScenario` and the topology checks, writes only the changed rows, increments the campaign revision and appends the change to `pa_campaign_changes`. Everything happens in one transaction. No snapshot is stored per edit.
- The portable scenario format and its schema version are unchanged. User properties, source IDs and historical evidence are preserved row by row. An export is a normal `.scenario.json` file that local mode imports.

## Concurrency

- Each edit names the revision it was based on (`expected`). A mismatch returns `409 stale_record` and the client shows the message. Edits to unrelated records both succeed in sequence.
- Commits on one campaign are serialized by the row lock, so two simultaneous edits to one record produce one success and one `409`.
- Advancement is two-step. `POST /advance/preview` computes a preview with the domain engine and keeps it on the server for five minutes. `POST /advance/confirm` recomputes the commit from that preview inside the transaction and rejects it with `409 stale_preview` if the campaign revision changed. Of two administrators who preview from the same revision, only the first confirmation commits. Clients never send movement or consumption results.

## Synchronization

- `GET /campaigns/:id` returns a snapshot with its revision.
- `GET /campaigns/:id/events?after=N` is a Server-Sent Events stream. Each message carries the changes after the client's revision. The server wakes all streams of a campaign after a commit and also checks every two seconds, so a second server process sharing the database is picked up.
- On reconnect the browser sends `Last-Event-ID` or calls `/updates?after=N`. The server replays up to 100 changes (4 MiB). If the history is unavailable or a revision gap appears, the response sets `reset` and the client reloads the snapshot.
- The client applies a change only if it follows its current revision exactly. Otherwise it resynchronizes. Selection, panel and label preferences are kept because the React state is not rebuilt.

## Authentication and authorization

- Discord OAuth2 with PKCE and the `identify` scope. The state is bound to the initiating browser by a short-lived cookie. Sessions are random tokens stored as SHA-256 digests with a seven-day lifetime. Cookies are `HttpOnly` and `SameSite=Lax`, and use the `__Host-` prefix and `Secure` under HTTPS.
- Roles per campaign: **admin** and **member**. Only administrators change state, preview or confirm advancement and grant access. A user must sign in once before being granted access.
- Visibility per campaign: **administrator-only** or **unrestricted testing**. Members can read only unrestricted testing campaigns. The read query enforces this, so a restricted campaign is never sent to a member. Faction views, intelligence filtering and order approval belong to v0.9.0. They will be added as server-side read models, not by hiding data in the browser.
- Writes must carry the configured frontend `Origin`. CORS allows that origin with credentials.

## Analytical datasets

Large terrain packages stay out of campaign state. A scenario references them through dataset manifests with a versioned `/terrain/...` URL and SHA-256 checksums for vector assets and raster tiles. On import the server rejects manifests without a versioned path or checksums. Browsers fetch the files from the static frontend, where they can be cached. The server reads the same files from `ATLAS_ASSET_DIR` for authoritative route assessment and advancement. Synchronization messages carry only the manifest rows.

## Limits and known gaps

- The in-memory preview cache holds at most 48 previews per process. With several server processes, an administrator must confirm on the process that created the preview. A single process is expected for about 40 players.
- Each commit reloads and revalidates the whole campaign. That costs about 80 ms on the 832-record Japan campaign, which is adequate for administrative edit rates. It is the first thing to optimize if edit rates grow.
- PostGIS is not required yet. Geometry is validated by the shared domain code.
- No paid infrastructure is provisioned. See [deployment](DEPLOYMENT.md).

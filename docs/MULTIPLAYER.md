# Shared campaigns (v0.8.0, administration in v0.8.1, player participation in v0.9.0)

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

## Administration (v0.8.1)

Every administrative tool in the shared workspace is a server operation in `operations.ts` that calls the same domain function local mode uses, checks the revision it was based on, and commits through the repository like any edit:

| Area | Operations |
| --- | --- |
| Military records | `military.save`, `military.delete`, `military.attach`, `military.detach`, `military.reposition`, `military.assign` |
| Bulk editing | `military.bulk` (selection, change and the preview's record revisions) |
| Gameplay configuration | `gameplay.apply`, `gameplay.remove` |
| Geography | `feature.save`, `feature.delete`, `features.import` (GeoJSON), `layer.save`, `layer.delete`, `dataset.save`, `dataset.remove` |
| Movement | `order.save`, `order.assess`, `order.schedule`, `departure.modify`, `execution.start`, `execution.pause`, `execution.resume`, `execution.cancel`, `execution.assume`, `mobility.save` |
| Regional clocks | `region.save`, `region.delete`, advancement preview and confirm |
| Air operations | `air.save`, `air.cancel`, `air.recall`, `air.recovery`, `air.outcome`, `airfield.condition` |
| Resources and infrastructure | `resource.adjust`, `resource.replenish`, `condition.save` (damage and repair) |

The **Administration** tab holds bulk editing, the gameplay package, layer management with GeoJSON import, and the change history. Record actions (reposition on the map, detach, replenish, delete, add to the bulk selection) sit under the record inspector; movement and air controls sit in their panels.

### Server-side reversal

Undo in a shared campaign is not a client snapshot. Each committed change stores its **inverse**: the previous value of every row it changed (journal rows excepted) and of every scenario-level field it changed, plus the list of keys it touched (migration `0002_change_reversal.sql`).

- `POST /campaigns/:id/revert {revision, reason}` applies the inverse to the current rows, validates the result, appends an `Undo` journal event naming the reversed revision and the reason, and commits it as a new revision. The reversed change is marked `reverted_by`.
- It is refused with `409 conflicting-change` when any later change touched the same records or fields; the message names those revisions, which must be reversed first. A change can be reversed once; reversing the reversal re-applies it.
- `GET /campaigns/:id/history` lists recent changes with actor, summary, time and whether they can still be reversed.
- Changes committed before v0.8.1 have no inverse and are reported as not reversible.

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
- Roles per campaign (v0.9.0): **owner**, **admin**, **player** and **observer**. v0.8.0 `member` rows migrate to observers (`0090_player_participation.sql`), and the creator of each campaign becomes its owner. Only owners and administrators change authoritative state, preview or confirm advancement and manage access. A user must sign in once before being granted access.
- Visibility per campaign: **administrator-only**, **restricted** (server-filtered player views) or **unrestricted testing**. See [permissions and information](PERMISSIONS.md).
- Writes must carry the configured frontend `Origin`. CORS allows that origin with credentials.

## Player participation (v0.9.0)

Participation records (members, grants, visibility rules, settings, intelligence, order submissions, adjudications and notifications) are server-side collections stored as extra rows (`play.*`) in `pa_campaign_rows`. They share the scenario's transactions, revision checks and change log, and they are not part of the portable `.scenario.json` format, whose schema version is unchanged. Server-side reversal never rewrites them: an order's audit trail survives the reversal of the change that approved it.

### Workspaces

- **Administrator workspace:** the full v0.8.1 workspace plus Players (members, factions, grants, visibility rules, defaults, order rules and a player preview), Intelligence, Review queue, Adjudication and Activity. "Preview this player's view" loads `GET /campaigns/:id/view?as=<account>`, which is the server's restricted read model for that member, not a filter in the browser.
- **Player workspace:** Forces (commanded formations first, then the searchable hierarchy of everything visible), Intelligence, Orders, Activity, geography and clocks. Observers see the same without order tools.

### Player orders and review

Players can submit ground and naval movement, air missions, interruption or cancellation requests, organization requests and replenishment requests.

- **Movement:** drawn with the existing route planner and checked with `POST /player/assess`, which runs the authoritative route assessment.
- **Air missions:** checked with `POST /player/air-check`, which runs the mission review.
- **Feedback:** both checks return only facts about the player's own order, with hidden names removed from the messages.
- **Submission:** `POST /player` with `submission.save`, `submission.withdraw` or `record.edit`. The response carries only the new revision. The filtered change arrives through synchronization.

Statuses: Draft, Submitted, Under review, Revision requested, Approved, Rejected, Scheduled, Executing, Completed, Cancelled and Reversed.

- **Reversed** (v0.9.1): an administrator reversed the change that carried out the approval, so the order or mission it created no longer exists, or the approved inventory or organization change was undone. The status is appended to the history (earlier revisions and history are never changed) and the player is notified. The review card explains the state; the administrator may approve again, request a revision or reject.
- **Derived status:** a linked submission's status follows its operation in both directions. An interrupted mission shows as Executing (interrupted), a resumed one as Executing, and a submission whose operation was reversed returns to Reversed even after it showed Completed.
- **Withdrawal** is refused (`409 not_withdrawable`) once the submission has created an operation; the player asks for a cancellation instead. A withdrawn submission no longer follows any operation.

- **Immutable revisions:** each revision of an order is stored with who made it, whether as a player or an administrator, and both real and campaign time. The repository refuses any commit that changes or removes an earlier revision.
- **Revise and withdraw:** the participation settings list the statuses in which players may revise or withdraw.
- **Administrator actions:** an administrator may start a review, request a revision, reject, approve, or approve with a modification. A modification appends an administrator revision.
- **Approval:** the player's order permission is checked again, then the order becomes an authoritative movement order (`saveOrder`, route assessment, `scheduleDeparture`) or air mission (`saveMission`, `validateMission`, `scheduleMission`), or goes through the matching cancellation, organization or inventory operation. Any validation failure blocks the approval. The submission links to the records it created, and its status follows their execution: Scheduled, Executing, Completed or Cancelled.
- **Batch review:** `POST /review/batch` previews a batch of decisions on a copy of the state. Batches whose orders share a formation are refused. Confirming re-runs the batch against the previewed revision and applies all of it or nothing.

### Adjudication

`adjudication.record` stores the authoritative outcome for umpires only.

- **Effects:** validated changes to record status, readiness, strength or aircraft, inventories, airfield conditions and infrastructure conditions.
- **Disclosures:** a list for different audiences. Each audience receives only its own report.
- **Journal:** the full result is written as journal events.

There is no automated combat.

### Advancement and notifications

Advancement is unchanged and administrator-only. Approved orders run in the existing engine. Afterwards the server notifies each player only about records they control, and sends administrators campaign-wide notices, including situations that need adjudication. Notifications carry audiences and record IDs, and a player receives one only when its audience matches and every record it names is in their view. Discord notifications are not implemented.

### Restricted synchronization

See [permissions and information](PERMISSIONS.md#live-sessions-and-revocation). A restricted change carries `base`, the viewer's previous visible revision, because revisions that changed nothing visible are skipped. The client applies a change only on top of `base`.

## Analytical datasets

Large terrain packages stay out of campaign state. A scenario references them through dataset manifests with a versioned `/terrain/...` URL and SHA-256 checksums for vector assets and raster tiles. On import the server rejects manifests without a versioned path or checksums. Browsers fetch the files from the static frontend, where they can be cached. The server reads the same files from `ATLAS_ASSET_DIR` for authoritative route assessment and advancement. Synchronization messages carry only the manifest rows.

## Limits and known gaps

- The in-memory preview cache holds at most 48 previews per process. With several server processes, an administrator must confirm on the process that created the preview. A single process is expected for about 40 players.
- Each commit reloads and revalidates the whole campaign: about 150–250 ms on the playable 5 MB Japan campaign against PostgreSQL (one full validation per commit since v0.8.1). Commits on one campaign are serialized, so four administrators editing at once wait for each other (about 0.9 s at the median). This is adequate for administrative edit rates; keeping the validated campaign in memory between commits is the next optimization if rates grow.
- Snapshot loads reuse the serialized scenario of the latest revision (up to four campaigns per process); membership is still checked on every request.
- PostGIS is not required yet. Geometry is validated by the shared domain code.
- No paid infrastructure is provisioned. See [deployment](DEPLOYMENT.md).

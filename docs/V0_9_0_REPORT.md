# v0.9.0 report: player participation, permissions, intelligence and order approval

Branch `claude/project-thread-mpzvca`, from v0.8.0 (`492a233`), with the completed v0.8.1 (`claude/v0.8.1-admin-deploy`, `28bd4e2`) merged before final validation. Main at `7a47708` (the joint December 1941 roster, PR #10) was merged afterwards and everything was revalidated. Nothing is deployed.

## Delivered

- **Membership and roles.** Owner, administrator, player and observer, with faction assignment and changes during a campaign. Changes are journalled, and `pa_membership_events` keeps the role history. Migration `0090_player_participation.sql` runs after v0.8.1's `0002_change_reversal.sql`.
- **Control permissions.** Grants on factions, commands, branches, formations, naval formations, ships, air units and installations, with separate view, edit and order rights. Branches inherit only through the chosen organizational hierarchies, never through physical attachment, and deny exceptions override them. See [permissions and information](PERMISSIONS.md).
- **Server-filtered information.** Per-category visibility (identity, position, composition, strength, equipment, inventories, readiness, movement orders, air missions, installations, infrastructure, clocks, administrative events and geography) by faction, command, player, branch, record or layer. Defaults cover the viewer's own faction and allied factions.
  - **Built on the server:** the restricted view is built there, with references, hosts, timestamps and revision markers sanitized.
  - **Applies everywhere:** search, hierarchies, stacks, totals, exports, notifications, error messages and synchronization all work on it.
- **Intelligence.** Contacts managed by administrators, with reported position, accuracy, observation time, estimated identity, type and size, confidence, source, disclosed characteristics and history. They never track real records. Administrators can reveal, update, correct or withdraw them. On the map they are drawn as reports, distinct from friendly counters.
- **Player orders.** Ground and naval movement drawn with the existing route planner, air missions, interruption and cancellation requests, organization requests and replenishment requests. Feasibility checks run the authoritative assessment and mission review and return only facts about the player's own order. Players never execute anything.
- **Order lifecycle.** Draft through Completed or Cancelled, with immutable revisions (enforced by the repository) and actors with campaign and real-world times on every step. The statuses that allow revision and withdrawal are configurable. Administrators can review, request a revision, reject, approve, or approve with a modification. Approval rechecks the player's permission and goes through `saveOrder`, route assessment, `scheduleDeparture`, `saveMission`, `validateMission` and `scheduleMission`. Submission status then follows execution.
- **Review queue.** Filters by player, faction, command, formation, type, departure window, region and status. It shows route, aircraft and resource details on top of the full authoritative workspace. Batch review previews on a copy and confirms against the previewed revision.
- **Manual adjudication.** Eight kinds of outcome with validated effects on records, inventories, airfields and infrastructure. Each audience gets its own disclosure, and the full result goes into the journal. There is no automated combat.
- **Advancement and activity.** The regional clocks and engine are unchanged and advancing stays administrator-only. Players are notified only about their own records, while administrators get campaign-wide notices, including situations that need adjudication. The activity feed is filtered by audience and records.
- **Secure synchronization.** Administrators replay the unrestricted change log. Everyone else receives per-viewer view diffs: snapshots, `/updates`, SSE and replay are all built from the current view. A permission change resets the client and a revocation sends `revoked`. v0.8.1's SSE drain handling is kept.
- **Workspaces.** The administrator workspace (the v0.8.1 tools plus Players, Intelligence, Review queue, Adjudication and Activity) and the player workspace (Forces, Intelligence, Orders, Activity, geography and clocks) are separate. The preview of a player's view is served by the server's restricted read model.
- **Persistence and exports.** Participation records are `play.*` rows in the existing transactional, revision-checked tables. The portable format is unchanged. A player's export holds only their view, the administration export holds the roster and participation records without secrets, and the administrator's portable export is unchanged.
- **Demonstration.** The fictional Kestrel–Corvid campaign (`packages/shared-campaign/demo.ts`) has two opposing factions and an allied one, an owner and an assistant umpire, three Kestrel and two Corvid commanders and a liaison observer. It includes partially disclosed allied strength, a detachment hidden from its own faction, outdated and approximate contacts, and deny exceptions. `pnpm --dir apps/server demo` seeds it when `ATLAS_DEMO_PLAYER_TOKENS` is set.

## Tests

- **Server** (`apps/server/tests/play.test.ts`, 9 tests):
  - **Permissions:** inheritance and exceptions, and attachment not inherited.
  - **Hidden data:** none in snapshots, exports or search.
  - **Direct API calls:** refused on the server.
  - **Synchronization:** replay and reconnection filtered, and clients reset on a permission change or revocation.
  - **Order lifecycle:** submission, approval, scheduling and execution, with immutable and stale revisions.
  - **Review actions:** revision requests, rejection, withdrawal, modification, and batch and concurrent review.
  - **Adjudication:** disclosures differ by audience.
  - **Intelligence:** correction and withdrawal.
  - **Roles:** owner and administrator separation.
  - **Totals:** the existing repository, API, authorization and v0.8.1 administration tests also pass, for 28 server tests in all.
- **Unit** (`tests/unit/participation.test.ts`, 6 tests): permission resolution, reference integrity of restricted views, antimeridian positions of visible and hidden records, a hidden edited geographical layer, access fingerprints and row diffs.
- **Browser** (`tests/shared/players.spec.ts`): four independent browser sessions (umpire, Kestrel ground and air commanders, Corvid commander) on one campaign.
  - **Different views:** each receives different records and intelligence.
  - **Orders:** the ground commander plots a route on the map, checks feasibility and submits it, and the air commander submits a mission.
  - **Direct calls:** refused, including an order against a hidden enemy record, which gets the same 404 as a missing record.
  - **Approval:** the umpire approves the route from the review queue. The first attempt was correctly blocked because the route crossed the Kestrel River without a documented crossing.
  - **Adjudication:** the umpire records an adjudication with a different report for each side.
  - **Advancement:** the umpire advances the clocks, and the Corvid view never mentions the Kestrel formation.
  - **Preview:** the umpire previews the Corvid commander's view.

## Validation

All checks ran locally on 5 December 2026 on an Apple M5 with Node 24, against the branch with v0.8.1 and main merged.

| Check | Result |
| --- | --- |
| `pnpm typecheck` (web) and `pnpm --dir apps/server typecheck` | Pass |
| `pnpm lint` | Pass (four unused-variable errors found on the first run, then fixed) |
| `pnpm test` (unit) | 203 passed (gameplay tests now count from the source roster, which grew from 832 to 2,202 records) |
| `pnpm test:server` | 28 passed |
| `pnpm test:e2e` (browser) | 35 passed |
| `pnpm test:shared` (two-administrator and four-player demonstrations) | 3 passed |
| `pnpm build`, `pnpm build:offline` (standalone `Pacific-Atlas.html`), `pnpm test:offline` | Pass, 19 offline tests |
| `pnpm --dir apps/server benchmark` | Both benchmarks pass |

**Benchmarks** (embedded PGlite, so database figures are conservative), on the 2,202-record joint December 1941 campaign:

| 40 clients | Unrestricted testing (4 admins, 36 observers) | Restricted (4 admins, 36 players on 36 different commands) |
| --- | --- | --- |
| Concurrent snapshot loads, p50 / p95 | 1,292 / 2,514 ms | 801 / 1,296 ms (player views 729–803 KiB) |
| Edit, p50 / p95 | 1,323 / 2,123 ms (4 concurrent admins; 345 ms uncontended) | 950 / 1,138 ms (sequential) |
| Request to delivery at all 40 clients, p50 / p95 | 1,287 / 1,905 ms | 951 / 1,139 ms |
| Player export | | 22 ms |

Before main was merged, on the 832-record Army roster, delivery was 586 / 766 ms unrestricted and 621 / 887 ms restricted, against 306 ms for v0.8.0. Delivery is slower than v0.8.0 because every non-administrator now gets a view built for them; row hashes are cached by identity, which took the first per-viewer implementation from about 2 s down to these figures. The roster's growth to 2,202 records scales every figure roughly in proportion.

## Limitations

- The campaign revision number is shared, so a player who reconnects can see that hidden changes happened, though not what they were.
- Information already sent to a player cannot be recalled. Revocation and permission changes stop future disclosure only.
- Each restricted view is rebuilt per member after a commit. The benchmark below measures 36 observers. A larger campaign or many more players would need a view cache shared by members with identical access.
- Reversing a change does not rewrite participation records: undoing an approval leaves the order marked Approved until an administrator updates it.
- The provisional gameplay package covers the 22 Army aviation types. The 52 Navy and Allied aircraft types added with the joint roster have no package values yet.
- Players use the existing route planner without automatic pathfinding. Routes start from the formation's position at approval.
- The player form for organization requests changes only operational attachment. Administrative parents and command links can be requested through the API, but the form does not offer them.
- Discord notifications are not implemented. Notifications are kept in the campaign (the latest 600).
- The player workspace shows the advancement panel read-only and has no player-side advancement summary beyond notifications and reports.
- Excluded, as specified: automated combat, intelligence generation, radar, pathfinding, logistics distribution, real-time advancement, diplomacy and AI.

## Decisions made without explicit guidance

See [decisions](DECISIONS.md#player-participation-v090). The main ones:

- Participation data lives on the server and is not part of the portable format.
- Every access change resets the client.
- Hidden and missing records return the same 404.
- Deny grants remove the rights they name.
- Batches of dependent orders are refused.
- Reversal skips participation records.
- Player exports are not importable.

## Hosted CI

Not run yet. The v0.8.1 workflow (`.github/workflows/ci.yml`) runs when the branch is pushed.

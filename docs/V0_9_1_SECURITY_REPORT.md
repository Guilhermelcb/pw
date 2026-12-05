# v0.9.1 Part A: CI, information security, order lifecycle and simulation regression

Branch `claude/v0.9.1-security`, based on main at `14ef0e2`. Committed locally and not pushed. Parts B and C of v0.9.1 are handled on separate branches.

## 1. CI stabilization

**Hosted CI.** The public GitHub Actions API (read on 2026-12-05) shows:

- The latest main run (`14ef0e2`) and its branch run (`49265df`) succeeded.
- The previous main run (`e89ba2c`) failed in one step: `validate-production.mjs`, at the journalled membership grant. Commit `49265df` fixed it.
- This branch has not run on hosted CI, because it has not been pushed.

**Strengthened production validation** (`apps/server/tools/validate-production.mjs`). After the administrator grants a membership, the validation checks all of the following. No assertion was weakened.

- The campaign revision increases by exactly one.
- The journal grows by exactly one event, and every earlier event is unchanged.
- That event records exactly one change: record `member:<account>`, field `role`, from absent to `admin`, with a "Campaign membership" summary.
- The rest of the scenario is deeply equal before and after, apart from `journal` and `updatedAt`.
- The administration roster contains the new administrator.
- The portable round trip produces no differences.

## 2. Information security audit

### Method

1. Every field of every section was traced from the authoritative scenario and participation state to the player read model (`campaignView`), the change diffs, the SSE stream, the player export and the error responses of player endpoints.
2. A canary campaign (`tests/unit/disclosure.test.ts`) places unique markers in a hidden enemy unit, a hidden air unit, an enemy-only aircraft type, a hidden layer and feature, orders, assessments, executions, missions, carrier motion, transfers, schedules, conditions, journal events, notifications and submissions. The markers are a name, an ID, coordinates to six decimals, a quantity, notes and custom properties. The test then asserts that none of them appear anywhere in the serialized player view.
3. Server probes (`apps/server/tests/play.test.ts`) send every player request that takes a record ID twice, once with a hidden ID and once with an ID that does not exist. The status and body must be identical.

### Findings and fixes

The view was rebuilt as an explicit allowlist (`packages/shared-campaign/view.ts`). Fields not listed are not sent.

| Area | Finding | Fix |
|---|---|---|
| Journal | A grant or edit on a hidden record produced a summary that named it. Administrators' reasons and adjudication text were sent. | Events are included only if every change concerns a visible record. Actor, reason and field values are removed, and adjudication summaries become "Adjudication". |
| Assessments and executions | Diagnostics, crossings, intervals, acknowledgements and the limiting record carried hidden record and feature IDs and names. Dependency hashes could be compared to detect hidden changes. | Hidden references are dropped, and text is scrubbed. Hashes and signatures become `restricted`. |
| Administrator identity | Acknowledgements, assumptions, submission history and intelligence history exposed umpire names and IDs. | Replaced with "Campaign administration". |
| Infrastructure conditions | Conditions on features in hidden layers were sent, with the administrator's reason. | Only conditions on visible features are sent, as "Reported condition". |
| Templates | Every equipment, aircraft and capability template was sent, revealing the enemy order of battle. | A template is sent only if a visible record or mission refers to it (closed over template-to-template references), if it has no faction, or if it belongs to one of the viewer's factions. |
| Notifications, schedules, outcomes | Free text could name hidden records. | Scrubbed by one cached regular expression that matches hidden names, short names and IDs. |
| Submissions after loss of sight | Progress of an operation kept arriving after the player lost sight of its subject. | Links are removed. Only the player's own history entries are kept, and the status is taken from the last of them. |
| Feasibility errors | An unexpected engine error could return its raw message, which may name a hidden record. | Errors are scrubbed in both the movement and air checks. |
| Regions and features | A region's boundary feature and a record's origin feature could point at hidden geography. | Removed when not visible. |

### Verified unchanged

- Membership checks run on every request, and origin checks run on state-changing requests.
- The SSE access fingerprint resets the stream when a grant, rule, role or setting changes. Revocation closes the stream and refuses later requests. Permission loss during a session is tested.
- Administrator-only history and the administration export are refused to players. The player export is built from the restricted view.
- Hidden and missing records return the same `404 unavailable` body for: movement subjects, air origins, recovery hosts and units, organization parents, replenishment, record edits, feasibility checks, air checks, and cancellation or withdrawal of another player's submission.

## 3. Order lifecycle

**Defect.** When an administrator reversed the change that carried out an approval, the submission stayed Approved (or Completed) while its order or mission no longer existed.

**Fix.**

- New status `Reversed`, appended to the history. Earlier revisions and history are untouched, and the repository still refuses any commit that changes them.
- The server revert path (`repository.revert`, `reverseApprovals`) marks the submissions whose approval was undone, including approvals without links such as replenishment, and notifies the player.
- The status now follows the operation in both directions:
  - interruption shows as Executing (interrupted), and resumption as Executing;
  - completion and cancellation show as Completed and Cancelled;
  - reversal shows as Reversed;
  - a withdrawn submission no longer follows any operation.
- From Reversed, an administrator can approve again, request a revision or reject. The review card explains the state and shows the last note.
- Withdrawal after an operation was created is refused (`409 not_withdrawable`).
- If the player loses permission after submitting, approval returns `409 player_lacks_authority` with an explanation, and the player's further submissions and checks are refused.

**Tests.** The server tests cover:

- reversal of a movement approval, then re-approval and a refused withdrawal;
- reversal of a replenishment approval (inventory restored), then rejection;
- loss of a grant before approval.

The existing lifecycle tests continue to cover approval with modification, revision requests, rejection, withdrawal and batch review.

## 4. Simulation regression

`tests/unit/simulation-regression.test.ts` uses the fictional campaign sandbox. It covers:

- ground movement by road and railway;
- a fuel-limited naval passage;
- air missions, including recovery aboard a moving carrier;
- ground, naval and aviation fuel, and stationary supply consumption;
- three regional clocks with pending transfers;
- attach and detach;
- a bridge destroyed at 03:00 and repaired at 14:00.

It checks three cases:

- One 18-hour advancement against twelve uneven steps.
- Region-by-region advancement, out of order, against advancing all regions together.
- Detaching and reattaching between steps against not doing so.

Positions, inventories, executions, schedules, subjects, transfers and missions must agree within 0.01 (metres, seconds, litres or tonnes). Campaign times are stored to the millisecond.

**Defect found and fixed** (`packages/domain/campaign/advance.ts`). In a single advancement, a formation that reached the destroyed bridge stopped for the rest of the advancement, even though the bridge was repaired before the target time. Split advancements resumed it. The engine now waits for the next condition change within the advancement, records a note and resumes. Waiting time is counted as `waitingSeconds`, not as `elapsedSeconds` progress.

No other differences were found. Working subsystems were not redesigned.

## Tests executed (local, macOS, Node runtime from the project memory)

| Check | Result |
|---|---|
| `pnpm typecheck`, `pnpm lint` | pass |
| `pnpm test` (unit) | 26 files, 215 tests pass |
| Server tests on PostgreSQL 16 (`ATLAS_TEST_DATABASE_URL`, excluding `tools/` benchmarks) | 5 files, 32 tests pass |
| `pnpm --dir apps/server typecheck` | pass |
| `validate-production.mjs` against local PostgreSQL | pass |
| `pnpm build` | pass |
| `pnpm test:e2e` | 35 pass |
| `pnpm test:shared` (two administrators, four players) | 3 pass |
| `pnpm build:offline`, `pnpm test:offline` | standalone rebuilt, 19 pass |

## Benchmark

**Method.** The existing 40-client restricted benchmark (`apps/server/tools/benchmark-*.test.ts`) was run standalone, on this branch and on a detached checkout of main, on the same machine. Machine load average was about 6 because other sessions were running. Runs in parallel with other test files were discarded, because contention reduced deliveries.

| p50 | main | this branch |
|---|---|---|
| Restricted snapshot | 565 ms | 651 ms |
| Change delivery to 40 clients | 686 ms | 772 ms |

A microbenchmark of the view pipeline puts the allowlist and scrubbing overhead at about 10%. Most of the remaining difference is within the run-to-run variation observed under that load.

## Remaining limitations

- **Unrestricted testing mode** sends the full campaign by design.
- **Restricted views are not complete scenarios.** A restricted view does not pass `parseScenario` when a mission host is `undisclosed` or a host's capabilities are redacted. It is a read model, as before.
- **A passenger hosted on a hidden carrier** reveals the carrier's position through its own visible position.
- **Template names are not scrubbed from free text.** Templates are filtered as records, but their names may still appear in free text.
- **Scrubbing fails closed.** A visible name that equals a hidden name is also replaced.
- **Information already delivered cannot be recalled** after access is revoked.

## Decisions made without owner guidance

- Added the `Reversed` submission status. Alternatives were reopening the submission as Submitted or silently returning it to Approved.
- Showed administrators to players as "Campaign administration" everywhere.
- Set template visibility to referenced, faction-less or own-faction templates.
- Counted the wait at a repaired condition as waiting time.
- Made withdrawal impossible once an operation exists, so that cancellation goes through the administrators.

## Blockers

None. Pushing and opening a pull request wait for the owner's approval.

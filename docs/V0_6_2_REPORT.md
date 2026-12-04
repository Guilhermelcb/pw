# Pacific Atlas v0.6.2 release report

## Baseline

Work began in `pw4` at `b8d3d226` (v0.6.1) on the new local branch `claude/project-thread-7goefy`. The previous branch `claude/project-thread-saysr1` and its remote copy matched the baseline, and the working tree was clean. The baseline passed 98 unit tests in 13 files.

## Functionality

- **Regional clocks.** Every scenario has a campaign-wide default region from 8 December 1941. Administrators can create regions with a name, a polygon boundary, a color and journalled history. All clocks share one chronology. The administrator advances one region, several or all, by a duration or to a target time. Nothing advances in real time.
- **Subject clocks.** Each independent ground formation, naval formation or independent ship records `lastSimulatedAt`. Attached units and hosted aircraft follow their root.
- **Scheduled departures.** Ready orders can be scheduled, paused, resumed and cancelled. They start at their departure time during an advance, or remain pending with a diagnostic when invalid.
- **Campaign advancement.** It previews before committing and reuses the existing execution engine and condition boundaries. The preview reports campaign, moving and waiting time, departures, arrivals, blocks, transfers and condition changes. Confirmation is one atomic, revision-checked commit with a single journal event. Discarding changes nothing, and a stale preview is rejected.
- **Cross-region synchronization.** Boundary arrival times use the continuous route-intersection tools. A crossing completes when the destination has reached that time. Otherwise a pending transfer holds the formation at the boundary. Overrides record a reason.
- **UI.** A header clock button opens the **Regional campaign clocks** panel. It covers region clocks and boundaries, selection, duration or target advancement, the preview with **Show on map**, confirmation, pending transfers, the schedule queue and clock history. The movement inspector schedules Ready orders. The map draws region outlines and pending-transfer markers from scenario state.
- **Sandbox.** **Campaign clocks sandbox** adds three fictional regions and scheduled departures for Kestrel (02:00), Copper (01:00) and Gannet (03:00) to the Terrain & Movement sandbox.

See [Regional campaign clocks](CAMPAIGN_CLOCKS.md).

## v0.6.1 defects corrected

1. **Crossings at joined transportation features.** A river met exactly where connected roads or railways join is now detected once, owned by the lower feature identity. A dead end that only touches the river is not a crossing.
2. **Duplicate inferred bridges.** When authored and imported hydrography represent the same river, the authored hit wins and the nearby imported hit is dropped. This applies to discovery and to route assessment.
3. **Connected railway continuation.** Rail transportation continues aboard onto a railway component connected at the committed position, not only the same feature ID.
4. **Interrupted transitions.** Cancelling or interrupting an execution during loading or unloading keeps the phase and remaining seconds. A repeated loading needs only the rest.

The analytical rules fingerprint is unchanged, so existing current assessments stay current.

## Clock and scheduling semantics

- A subject without a clock row uses its region's clock. Each simulation starts at the later of the subject time and its execution clock, so elapsed time is never simulated twice.
- This holds across regional, multi-region and manual advances, transfers, resumes and membership changes.
- Administrative repositioning does not simulate time.
- A departure never moves before its time. An advance assesses a stale or missing route at the departure instant.
- At each effective condition boundary the engine reassesses only if dependencies changed, then continues where permitted. Clocks reach their target even when nothing can move.

## Persistence and migration

Schema version 6 adds the `campaign` object (regions, schedules, subject clocks, transfers, revision), documented in [Data model](DATA_MODEL.md#version-6-regional-campaign-clocks). Earlier versions gain the default region at their campaign date.

Executions that had been advanced manually beyond that date receive a subject clock at their execution time. Later advances therefore do not duplicate movement.

IndexedDB stores the campaign object with the scenario revision. Export, import, branching and undo and redo carry it.

## Tests and benchmarks

- `pnpm typecheck`, `pnpm lint`, `pnpm test`: 114 unit tests in 15 files passed. New coverage includes:
  - independent clocks; one, several or all regions;
  - scheduled, paused and invalid departures;
  - partial movement, arrival and the six-hour example;
  - no duplicate time after manual advances, resumes and transfers;
  - grouped formations and hosted aircraft;
  - synchronized, pending, completed, overridden and held transfers, and multiple boundaries;
  - dated bridge destruction, and a blocked route whose clock still advances;
  - rail transitions;
  - stale previews, atomic persistence, migration, export, import and branching;
  - the four defect corrections.

  The local runner also collects a pre-existing `.worktrees/demo-seed` copy of older tests, which reports its own passing results.
- `PW_DISABLE_TS_ESM=1 pnpm test:e2e --workers=1`: 26 browser tests passed. The new campaign test previews one region, discards, advances all regions six hours, confirms, then undoes, redoes, reloads and exports. The military export test now expects schema 6.
- `pnpm build`, `pnpm build:offline`, `pnpm test:offline`: the build succeeded and 18 standalone tests passed. The standalone HTML was regenerated.

Simultaneous advancement of cloned fictional formations, each with a scheduled road march, across all four regions for six hours. Measured on macOS with an Apple M5 and Node 24.22.3 in one run:

| Formations | Preview | Commit (recompute and verify) | Next six-hour preview |
| ---: | ---: | ---: | ---: |
| 10 | 88 ms | 61 ms | 21 ms |
| 50 | 248 ms | 256 ms | 102 ms |
| 100 | 570 ms | 866 ms | 206 ms |

The first preview includes assessing each route at departure. Every formation departed and moved. The process peaked at about 263 MiB RSS.

```sh
pnpm exec vitest run tools/benchmark-campaign.test.ts
```

## Hosted CI

Nothing was pushed, so no hosted run covers these changes. The GitHub Actions page for the private repository could not be read from this session: the Chrome extension was not connected and the built-in browser is not signed in. The v0.6.1 report recorded the baseline run 47238814222 as in progress. All suites above were run locally.

## Limitations

- No pathfinding, conflict resolution between scheduled orders, combat, fuel or supply consumption, air missions, multiplayer, permissions or real-time simulation.
- Overlapping regions resolve by list order. Region membership uses the formation root's position.
- The staleness guard fingerprints all orders, executions, records, conditions and features. Any edit after a preview, even an unrelated one, requires a new preview.
- Boundary transfer times have millisecond resolution, so a position at a boundary can differ by about a millimetre.
- A chained order prepared from a position that later movement changed still needs to be rebased, as before.
- The existing Vite bundle-size warning remains.

## Decisions made without explicit guidance

- Region boundaries are polygon features referenced by ID, so the existing editing, validation and import tools apply.
- A new region starts at the campaign-wide clock. `campaignDate` mirrors the default region.
- Subject clock rows are stored only when needed and dropped once a subject is in step and idle.
- The per-execution manual advance remains and puts that formation ahead of its region instead of being removed.
- A transfer completes if the destination is advancing to or past the arrival time in the same operation.
- **Preview admission now** is bounded by the origin clock. **Hold in origin region** pauses the execution.
- An invalid scheduled departure stays **Scheduled** with a diagnostic rather than being cancelled.
- The schema moved to version 6 so older editors reject regional clocks instead of silently dropping them.

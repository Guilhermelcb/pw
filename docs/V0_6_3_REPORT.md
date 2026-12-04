# Pacific Atlas v0.6.3 release report

## Baseline

Work began at `6f6aeb1` (v0.6.2 merged into `main`) on the new local branch `claude/v0.6.3-resources`, in its own worktree. Air operations (v0.7.0) are developed in parallel on a separate branch. This branch is intended to merge first.

## Functionality

- **Shared resource system.** It covers ship fuel, ground fuel, aviation fuel and general supplies, using one catalog and one consumption engine. Inventories have a quantity, capacity, unit and reserve, inherited from templates and overridable per entity. Unknown quantities are different from zero. Ammunition rows are preserved and not consumed.
- **Naval fuel.** Each ship consumes its own fuel from its class profile, interpolated between points and never extrapolated. A formation's endurance is that of its most limited ship. A ship that runs out is not detached.
- **Ground consumption.** Rules apply by distance and time, movement mode, dominant terrain and activity: moving, loading, unloading, waiting and stationary. Units without rules consume nothing. Railways use no ordinary fuel unless a rule names them.
- **Ownership.** Each entity consumes only from its own inventories. Formation totals are derived. Independent subordinates and hosted aircraft are not charged when their parent or carrier moves.
- **Exhaustion.** Movement stops at the furthest point the resources allow above their reserves. Only actual use is consumed, the limiting entity is named, completed movement is kept and clocks continue.
- **Campaign time.** Manual and regional advances charge movement and transition time. Campaign advances also charge stationary time. Synchronization delays, administrative repositioning and earlier time are never charged.
- **UI.** The inspector's **Resources** section shows quantity, capacity, fill, use, endurance, range and the limiting unit, and replenishes or corrects inventories with journalled, undoable commits. Movement and campaign previews list consumption, shortages and exhaustion.
- **Sandbox.** **Campaign clocks sandbox** adds labelled fictional values. They include a naval task force limited by one ship, motorized formations using fuel, and infantry using supplies.

See [Resources and consumption](RESOURCES.md).

## v0.6.2 clock corrections

1. A route ending exactly on a region boundary arrives without a transfer. A formation standing on a boundary transfers at its current time.
2. Reaching the simulation step limit produces an explicit diagnostic.
3. Editing region boundaries reassesses each subject's governing region without losing its time.
4. A departure scheduled exactly at the advancement target starts at that time.
5. Attaching or detaching between roots with different clocks keeps the later simulated time and never simulates time twice.

Details are in [Regional campaign clocks](CAMPAIGN_CLOCKS.md#v063-corrections).

## Persistence and migration

Schema version 7 makes inventory quantities optional. It adds inventory reserves, `resourceProfile` on entities and templates, the `consumption` record action and three journal event kinds. Version 6 documents are upgraded by changing the version number only, so existing scenarios consume nothing until they are configured. See [Data model](DATA_MODEL.md#version-7-resources).

## Tests and benchmarks

- `pnpm typecheck`, `pnpm lint`: clean.
- `pnpm exec vitest run tests/unit`: 136 tests in 17 files passed, up from 114. The new `resources.test.ts` covers interpolation and no extrapolation, per-ship use, the limiting ship, ground fuel by mode and terrain, railways, supplies, hierarchy and hosted aircraft, exhaustion, stationary use and shortages, replenishment, duplicate prevention, migration, the five clock corrections and the sandbox.
- `PW_DISABLE_TS_ESM=1 pnpm test:e2e --workers=1`: 27 browser tests passed. The new resources test previews a six-hour advance with Skua's exhaustion, confirms, exports, fills Skua's fuel from the inspector and undoes the change.
- `pnpm build`, `pnpm build:offline`, `pnpm test:offline`: the build succeeded and 18 standalone tests passed. The standalone HTML was regenerated.

The benchmark advanced cloned fictional formations six hours across all regions, with and without resource rules. It was measured on an Apple M5 with Node 24.22.3 in one run:

| Formations | Consumers | Preview | Commit | Next preview | Preview with resources | Commit with resources | Next preview with resources |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 24 | 82 ms | 52 ms | 25 ms | 30 ms | 27 ms | 15 ms |
| 50 | 104 | 247 ms | 166 ms | 77 ms | 295 ms | 201 ms | 76 ms |
| 100 | 204 | 470 ms | 415 ms | 144 ms | 521 ms | 557 ms | 166 ms |

The first preview without resources includes warm-up. Resource tracking adds about 10–35% at 50 to 100 formations. The process peaked at about 291 MiB RSS.

```sh
pnpm exec vitest run tools/benchmark-campaign.test.ts
```

## Hosted CI

Nothing was pushed, so no hosted run covers these changes. All suites above were run locally.

## Limitations

- Installations have no clock rows. A region boundary edit could charge an installation's stationary use again for the same period.
- Adding the first inventory to a ground unit can change its movement roles and require execution review.
- Terrain modifiers are edited through JSON import only. Custom movement modes are not listed in the rule form.
- Shortage times are approximate. No automatic resupply, logistics network or ammunition expenditure exists.
- The existing Vite bundle-size warning remains.

## Decisions made without explicit guidance

- Base units are tonnes for ship fuel and supplies, and litres for ground and aviation fuel.
- A missing terrain modifier means ×1. Loading, unloading and waiting fall back to the stationary rule.
- Exhaustion stops the whole subject. Stationary use ignores reserves and clamps at zero with a shortage.
- An unknown ship fuel rate blocks only ships whose fuel is tracked.
- A subject within 1 m of a boundary keeps its region. A subject that changes region keeps its former time.
- On attachment, the later clock wins and the gap is skipped rather than simulated.
- Schema moved to version 7, so older editors reject resource data instead of dropping it. Air operations should use version 8.

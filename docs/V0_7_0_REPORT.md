# Pacific Atlas v0.7.0 integration report

## Branch integration

The shared baseline was `6f6aeb1cc4bfec40783636adad5ec3fb71b8c846`. Work resumed from Claude's aviation domain commit `4b59f06` and the unfinished UI in `claude/v0.7.0-air-operations`. The branch records the finished editor interface at `06a9eae`. The local merge `49ace96` integrates the resource branch at `2d27428`. Main and the resource worktree retain their original branch state. The integrated release stays on the local aviation branch.

## Implemented

- Existing military records provide aviation organization, aircraft type profiles, airfield and carrier capabilities, hosting, condition and aircraft availability. Flight records hold the allocated aircraft while airborne.
- The editor includes a mission planner, queue, airfield and carrier summaries, editable airfield status, routes, range and endurance overlays, recovery and outcome controls. The map shows one symbol per active mission.
- Campaign advancement now includes flight phases, synchronized regional transfers and carrier position fixes from simulated movement intervals. Scheduled missions enter preparation at the exact departure instant. Recovery can divert or require adjudication.
- Aviation fuel loads once from the shared inventory at takeoff. Subsequent advances consume persisted onboard fuel. The preview and journal show the source debit and flight consumption separately.
- Schema v7 stores aviation missions, flight state, fuel allocations and relevant carrier intervals with the scenario revision. Scenario v6 and resource-only v7 files open with an empty aviation collection. The repository commits flights, clock and inventory changes, and journal events together. Portable export, branching and undo preserve the aviation collection.

The fictional campaign sandbox demonstrates moving carrier operations, a ferry that rehosts a whole squadron, a closed alternate airfield, an endurance-limited draft, and simultaneous naval and ground resource use. [Air operations guide](AIR_OPERATIONS.md)

## Local validation

- `pnpm typecheck`, `pnpm lint` and `pnpm test` passed. The unit suite passed 164 tests, including 28 aviation tests.
- The final serial Chromium suite passed all 30 tests against a server started from the aviation worktree. It covered map-based draft planning, scheduling, availability inspection, clock advancement, fuel accounting, portable export and reload.
- `pnpm build` and `pnpm build:offline` passed. The production build retains the Vite chunk-size warning.
- `pnpm test:offline` passed all 19 tests. A separate Chromium check opened the standalone HTML directly and displayed the fictional aviation queue without a server.

## Performance

A six-hour synthetic campaign advancement was measured on an Apple M5 with Node 24.22.3. Each row includes four scheduled demonstration flights and several demo ground and naval operations alongside the stated number of additional ground formations. All rows handled four air missions, transferred fuel into three onboard allocations, and loaded 18,000 L in total. These are single-run measurements.

| Additional ground formations | Preview | Recomputed commit | Next preview |
| ---: | ---: | ---: | ---: |
| 10 | 245 ms | 151 ms | 93 ms |
| 50 | 1,033 ms | 911 ms | 370 ms |
| 100 | 2,129 ms | 1,126 ms | 340 ms |

Peak process RSS was 265 MiB across the benchmark run. Reproduce with `pnpm exec vitest run tools/benchmark-campaign.test.ts`.

## Hosted CI

The shared baseline's **Editor checks** run passed the frozen install, type check, lint, unit tests, production build and Chromium installation. Two browser tests failed. One picked the first installation from a newly seeded scenario, and the other exceeded the initial save wait. The branch uses the authored installation's name and gives the existing startup assertion time to observe recovery. The baseline skipped both standalone steps. The integrated release has no hosted run. [Baseline workflow](https://github.com/Guilhermelcb/pw/actions/runs/47264813326)

## Decisions and remaining limitations

The default fuel rule scales a limited stock across the mission's aircraft in proportion to configured tank capacities. Each type uses its selected flight rate throughout its airborne phases. Unused fuel stays recorded with the mission on recovery for manual accounting. A missing stock uses configured endurance and surfaces a warning.

The campaign uses one shared chronology and stops a cross-region flight at the receiving boundary when needed. When a moving carrier's region is behind, the preview conservatively caps the involved flight at the carrier clock. Historical position fixes are retained for open missions and reflect the simulated movement geometry. Administrative edits to old route geometry can leave only the recorded endpoints for those intervals. Closed-field or recovery failures stay available for adjudication.

The release models fictional flight and resources. Mission labels carry no automatic combat, damage, detection or maintenance effects.

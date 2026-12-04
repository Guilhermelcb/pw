# Pacific Atlas v0.6.1 release report

## Baseline

Work began in `pw4` at `7217709636bb4ff427acab747efad8b6273cdc9f` on `claude/project-thread-saysr1`. The preceding implementation commit was `eff0c8684a8ef50b1840fe2e9263fb150c159654`. The baseline passed 89 local unit tests. **Editor checks / validate** already used `ubuntu-24.04` and kept its Playwright installation and coverage. The milestone adds code and tests within the existing workflow.

## Crossing discovery and operational state

- Indexed authored transportation components and water features yield candidates from transverse line intersections or a bounded span across a mapped river polygon. Bank endpoints, tangencies and collinear edges do not qualify. Authored geographical exclusions and campaign dates determine effective sources. Reference-only transport is excluded at the feature and layer levels.
- A candidate's identity derives from transportation feature, component, water feature and intersection occurrence. A registered point stores this association, including station and source provenance. A unique match within tolerance retains the registered point through small changes. A major source edit can leave a registered crossing available in the layer for manual reconciliation. Sharing one point between transportation components requires an explicit binding for each.
- Road and railway traces use the associated crossing. Off-road plans use their mobility profiles and may select an explicit crossing waypoint. Documented crossings can replace inference with a bridge, ford, ferry, causeway, tunnel or an explicitly absent crossing. A documented crossing can define a water span, delay, profile permissions and individual load limits. Conditions apply optional damage-specific restrictions. Closed, destroyed and under-repair crossings stop affected movement.
- The map shows regional results from zoom 8, with search, transportation and condition filters, provenance, registration and classification editing. Repair records an **Operational** condition on the same point. Registered crossings and conditions survive reload, portable export, branching and undo or redo. Repeated discovery writes no journal event.

See [Infrastructure crossings](INFRASTRUCTURE_CROSSINGS.md).

## Coastline validation

The release packages a full-resolution GSHHG 2.3.7 clip for Singapore–Johor from 103.45–104.15° E and 1.10–1.65° N. Its 79 polygons occupy 90,658 bytes of GeoJSON. The regional generator clips and validates the hierarchy from L1–L4, checks the pinned source SHA-256 and records the asset digest. The asset and LGPL-3.0-or-later notices are available in both the production assets and the standalone HTML. Automated checks use open water in Johor Strait and land on both sides, and identify Pulau Ubin as land. [GSHHG release](https://github.com/GenericMappingTools/gshhg-gmt/releases/tag/2.3.7), [NOAA shoreline documentation](https://www.ngdc.noaa.gov/mgg/shorelines/shorelines.html)

Detailed modern land blocks naval movement by default. The scenario can elect to review detailed modern findings. Coarse land findings require scoped review. Mixed coastline contact produces a warning, and missing coverage remains explicit. Historical corrections remain authoritative for the surface fields they define. A modern shoreline exception applies only to the administrator's recorded span and source revision. The same continuous validation applies to a traced sea lane. Geometry remains subject to source quality and the geodesic approximation.

Tagged river polygons and historical water corrections can represent navigable channels. The assessment evaluates their effective surface. No comprehensive depth, tidal or draft model was added. Luzon and Laguna packages retain their existing evidence ratings. Detailed coverage outside Singapore–Johor requires another package.

See [Terrain datasets](TERRAIN_DATASETS.md) and [Terrain analytics](TERRAIN_ANALYTICS.md).

## Reservations, railway state and effective time

Reservation checks combine each open execution's root, committed participant IDs and live physical descendants, including hosted passengers. The shared validator protects start, resume, review, reconciliation, preview, commit, physical edits, repository saves and scenario import. Preview commit recomputes progress from authoritative state. Accepting reconciliation verifies the independent root, committed pose, route and current restrictions. Termination and replanning retain committed movement history.

Railway endpoints apply explicit loading and unloading delays. The execution stores its current phase, transition progress and carried cohort. A later order continues aboard on the same traced component at the same committed position with the same participants. An order leaving rail unloads first. Differences in corridor or cohort require a new transfer. Unknown delays produce diagnostics and require scoped approval where policy permits.

At a scheduled condition change, movement or waiting through the earlier period may be committed. The new condition wins at that campaign instant before a crossing or transition can continue. A bridge already passed is omitted from the execution's remaining crossing dependency check. The execution clock also provides the earliest assessment time for the same formation's next order. The scheduler still stops at effective boundaries when an incoming preview begins before them. It can conservatively stop at a broad corridor change even when the detailed assessment remains usable.

See [Movement execution](MOVEMENT_EXECUTION.md) and [Ground mobility](GROUND_MOBILITY.md).

## Migration and demonstration

Existing scenario versions still migrate to schema v5. Crossing points use the existing feature and condition stores. Rail state, dependency details, scoped approvals and coastline quality are optional fields. Existing saved assessments require reassessment under the new rules. Scenario imports with conflicting reservations or a mismatched order subject are rejected and require correction in the source scenario.

Open **Terrain & Movement sandbox** for fictional demonstrations. Compare the operational Meadow Road bridge, the destroyed Orchard Road bridge, the timed Mill Road destruction at 10:00 UTC and repair at 18:00 UTC, and the documented ford. Kestrel's roads and railway cross the same river on independent structures. Heron's off-road order exercises the unknown-crossing review. The Oyster Island and Oyster Channel drafts compare an island with a documented water correction. Lark's first railway order retains its members aboard. After it completes, rebase and prepare the second leg to test continuation and final unloading. Starting the Kestrel and Heron orders before attempting to physically transfer Ash Regiment illustrates the reservation conflict.

## Validation

- `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm build`. The unit suite passed 98 tests across 13 files.
- `pnpm test:e2e --workers=1` with Playwright 1.52.0 and Chromium 136. The serial suite passed 25 tests. One earlier run with two workers reached the existing military-map zoom assertion after its five-second timeout while a build was also running. The assertion passed in the serial run.
- `pnpm build:offline` and `pnpm test:offline`. The standalone suite passed 18 tests, including inspection of the embedded regional asset and its license.
- Rebuilding the GSHHG regional clip reproduced its GeoJSON, manifest and normalized upstream notices byte for byte. The bundled asset SHA-256 is `7c850640e4ab8f44c213ef803242d9f0616f478d48f40f0daf22abea1d68b14b`.

## Performance

Measured on macOS with an Apple M5, Node 24.22.3 and headless Chromium 136. The synthetic network contained 3,600 roads and 3,600 rivers. It produced 3,600 crossings. Warm query and reservation times use five-run medians. Other rows show one measurement. The browser benchmark uses a same-origin page with real IndexedDB and excludes initial map rendering.

| Workload | Node | Chromium |
| --- | ---: | ---: |
| Build network indexes | 31.68 ms | 23.7 ms |
| First discovery after indexing | 80.03 ms | 71.4 ms |
| Repeat full discovery | 8.37 ms | 6.6 ms |
| Indexed query for 154 crossings | 0.41 ms | 0.3 ms |
| Edit one road and run the indexed query | 6.86 ms | 6.9 ms |
| Full query after the local edit | 8.34 ms | 6.7 ms |
| Cold cooperative discovery | 120.31 ms | 102.7 ms |
| Largest timer gap during cold cooperative discovery | 30.84 ms | 45.1 ms |
| Save and reopen 7,200 features in IndexedDB | — | 94.6 ms |
| Assess a road route | 6.50 ms | 5.8 ms |
| Detect stale assessment after bridge destruction | 0.33 ms | 0.3 ms |
| Reassess the destroyed crossing | 1.65 ms | 1.6 ms |
| Index 79 detailed shoreline polygons | 11.97 ms | 13.1 ms |
| Check a 1,001 km geodesic through the regional footprint | 32.03 ms | 31.7 ms |
| Check an 81 km archipelagic route | 12.58 ms | 14.5 ms |
| Validate 64 open reservations | 0.04 ms | 0.1 ms |

The Node benchmark process peaked at 281 MiB RSS including the test runner and both networks. The largest timer gap includes scheduling and synchronous packed-tree construction. These figures describe the measured footprint and workload.

```sh
pnpm exec vitest run tools/benchmark-movement-v061.test.ts
node tools/benchmark-movement-v061-browser.mjs
```

## Hosted CI

At the latest GitHub check for the baseline, push run 47238814222 was **in progress**. Setup, frozen install, type checking, lint, unit tests and the production build reported success. The workflow still showed Playwright installation, the browser suite and both standalone steps as pending. The milestone was verified locally. It has no hosted run associated with the local changes. [Baseline workflow](https://github.com/Guilhermelcb/pw/actions/runs/47238814222)

## Decisions and remaining limitations

The default river-span inference limit is 250 m, the association tolerance is 25 m, and marker display begins at zoom 8. The scenario's mobility settings can change both distance thresholds. A cross-order rail continuation requires the same traced component. The editor has no independently modeled railway service or rolling-stock identity.

Incremental crossing discovery reuses the indexed hydrography and unaffected transportation geometry. Cold regional discovery yields during geometry preparation and candidate evaluation. Final packed-tree construction still runs on the main thread. Large uploads or unusually complex features can produce longer pauses. Generic asset quality depends on the source. The example clip's topology was validated during generation. Optional local datasets remain subject to availability and their own licenses.

Modern shoreline exceptions are recorded on editable orders. An active execution can adopt a valid geography correction through reassessment and reconciliation. Recording a new order-level exception requires ending or replanning the open execution.

The existing Vite bundle-size warning remains. Hosted CI completion for this milestone remains unverified until a branch containing the changes is pushed and its checks finish.

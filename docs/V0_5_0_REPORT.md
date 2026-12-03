# Pacific Atlas v0.5.0 release report

**Analytical Terrain, Ground Mobility & Basic Movement Execution.** Routes are assessed against analytical terrain that is independent of the basemap. Historical corrections and campaign changes override a modern baseline property by property. Configurable mobility rules give ground and naval speeds. An administrator can execute Ready orders in deterministic, previewed steps that move real units and ships.

- Baseline: `a84fb4f` (v0.4.0). Its hosted GitHub Actions run #5 passed.
- This milestone is committed locally on `claude/project-thread-saysr1`. It has not been pushed and has no hosted run.

## Fixed v0.4.0 defects

- **Route boundaries.** Legs and segments are active on half-open distance intervals. At an exact boundary the earlier leg is complete and the next is active. Zero-length legs are never active. Arrival leaves no active leg. Departure and arrival bearings are separate (`routeProgress`).
- **Controllers and movers.** Subjects resolve explicit roles: anchor, controller, physical mover, passive passenger, nonparticipant, and direct or aggregate resources. A headquarters is not an extra mover unless set to `Controller and mover`.
- **Acknowledgements.** They are condition-specific: code, target, condition fingerprint, actor, reason and time. They go stale when the condition changes. v0.4 free-text notes are kept but never authorize, and errors cannot be acknowledged.
- **Participant conflicts.** Conflicts compare groups recomputed from current records with stored snapshots. A snapshot that no longer matches its recomputed group is an error, and active or paused executions hold their participants.
- **Readiness.** Planning, terrain assessment, feasibility, rules and execution are separate facets. Ready no longer implies feasibility.
- **Snapping.** Segments longer than 20 km are densified for snapping, so the hit matches the stored reference. Search bounds wrap across the Date Line and world copies.
- **Also fixed during development:** geography edits failed validation once executions existed, and branching left executions pointing at the source scenario.

## Implemented functionality

| Area | Summary | Guide |
| --- | --- | --- |
| Datasets | Provider-neutral manifests, PAAT raster tiles with bounded LRU cache, coarse vector land/water, fictional generated fixture, real pilot | [TERRAIN_DATASETS](TERRAIN_DATASETS.md) |
| Terrain | Taxonomy, land-cover compositions, elevation, slope, ruggedness, land/water, wetness; nodata as unknown; inspector; five analytical map layers | [TERRAIN_ANALYTICS](TERRAIN_ANALYTICS.md) |
| Corrections | Historical and campaign polygons (GeoJSON-portable), property-specific deterministic precedence, effective dates, conflicts, journal events, campaign infrastructure conditions | [HISTORICAL_TERRAIN_CORRECTIONS](HISTORICAL_TERRAIN_CORRECTIONS.md) |
| Route analysis | Midpoint sampling, merged intervals, river crossings, transitions, obstacle diagnostics, feasibility, dependency fingerprints and staleness | [TERRAIN_ANALYTICS](TERRAIN_ANALYTICS.md#route-analysis) |
| Mobility | Configurable ground profiles, slowest-physical-mover formations, railway loading, duty cycle, naval speed with ship restrictions | [GROUND_MOBILITY](GROUND_MOBILITY.md) |
| Execution | Readiness, deterministic preview and guarded commit, partial progress, exact transitions, heading policies, pause, resume, cancel, completion, assumptions, reconciliation, undo and redo | [MOVEMENT_EXECUTION](MOVEMENT_EXECUTION.md) |
| Persistence | Schema v5 with documented migration; IndexedDB v5 tables; atomic commit of position, execution and journal | [DATA_MODEL](DATA_MODEL.md#version-5-additions-and-migration) |

Architectural changes are described in [ARCHITECTURE](ARCHITECTURE.md). In short:

- the new `packages/terrain-data`, `packages/domain/terrain` and `packages/domain/mobility` packages;
- `movement/execution.ts` as pure functions;
- the web terrain environment that resolves manifests to providers;
- derived overlays for the analytical grid and execution progress.

## Real GIS data

The **Singapore and southern Johor** pilot (103.5–104.0° E, 1.2–1.8° N) was built from ESA WorldCover 2021 v200 and Copernicus DEM GLO-90. The two source files total about 40 MB and are verified by SHA-256. Output is 30 tiles at 0.002° (about 220 m), 2.6 MB, committed under `apps/web/public/terrain/`. Elevation ranges from −27.7 m to 619 m. Spot checks:

- Bukit Timah: land above 100 m;
- Singapore Strait: sea;
- central Singapore: urban;
- Gunung Pulai: above 300 m with slopes above 10°.

Licences are CC BY 4.0 for WorldCover and the Copernicus DEM licence (free use with attribution) for GLO-90. Notices are in `licenses/TERRAIN.txt`. The attribution text follows the providers' published statements and should be checked against the licence texts before a public release. The pilot is a modern baseline, not 1941 terrain. See [TERRAIN_DATASETS](TERRAIN_DATASETS.md#singapore-and-southern-johor-pilot) for preparation and limitations.

## Demonstration scenarios

The **Terrain & Movement sandbox** contains only fictional data:

- the Kestrel Valley fixture terrain;
- fictional roads, a railway, a river and bridges;
- four historical corrections and one dated campaign flood;
- a closed railway spur;
- three demonstration mobility profiles, labelled `Demonstration` and fictional;
- a grouped division with two attached regiments and one detached regiment;
- an aggregate division and a motorized brigade;
- a carrier task force with escorts and hosted aircraft, and an independent escort;
- six orders that exercise feasible, warning, incomplete and blocked results.

None of the values are game rules.

## Tests and builds

All results are from local runs on 3 December 2026.

| Check | Result |
| --- | --- |
| TypeScript (`pnpm typecheck`) | passed |
| ESLint (`pnpm lint`) | passed |
| Unit tests (`pnpm test`) | 82 passed in 11 files, including 38 new v0.5.0 tests: terrain 11, assessment 11, execution 10, persistence v5 5, pilot 1 |
| Chromium tests (`PW_DISABLE_TS_ESM=1 pnpm test:e2e`) | 22 passed, including 6 new terrain and execution specs |
| Production build (`pnpm build`) | passed. JavaScript is 1.66 MB minified and 479 KB gzip, so Vite shows its chunk-size advisory. |
| Standalone build (`pnpm build:offline`) | regenerated `dist/Pacific-Atlas.html` (4.2 MB) |
| Standalone checks (`pnpm test:offline`) | 17 passed |
| Served standalone | Registering the pilot on `dist/` served over HTTP loads the tiles with no page errors. |

The six new browser specs cover the 22 workflows of the specification:

| Workflows | Spec |
| --- | --- |
| 1 inspect terrain, 2 modern land cover (pilot registration and fetch) | Analytical terrain inspection |
| 3 create correction, 4 effective change, 20 stale assessment | Creating and changing a historical correction |
| 5 mobility profile, 6 off-road route, 7 road route, 8 warnings | Mobility profiles are editable |
| 9 preview, 10 discard, 11 commit, 12 grouped division, 13 detached regiment stays, 17 pause and resume, 18 reload, 19 undo and redo | Ground execution |
| 14 naval formation, 15 hosted aircraft, 16 orientation | Naval execution |
| 21 basemap switch, 22 export and reopen with execution state | Switching visual basemaps |

Essential tests use the fictional fixture and need no network. Hosted CI: the v0.4.0 baseline passed. These local commits have no hosted run because nothing has been pushed.

## Performance

**Hardware:** Apple M5 (10 cores, 16 GB), macOS 25.6, Node 24.22.3, Chromium 136.0.7103.25 headless. Each figure is the median of 10–2,000 runs as noted in the JSON output. Single-run values are marked.

- `tools/benchmark-terrain.test.ts` runs in Node with fake IndexedDB and reads pilot tiles from disk.
- `tools/benchmark-terrain-browser.mjs` runs the same `tools/terrain-bench.ts` in Chromium against the Vite dev server. It uses real IndexedDB and fetches tiles over loopback HTTP with `cache: no-store`.
- Chromium rounds `performance.now()` to 0.1 ms, so its sub-millisecond figures read as 0.

**Fixtures:**

- pilot: 30 tiles, 0.002° cells, 10,000-point grid;
- fictional fixture: 0.01° cells, 5 corrections;
- the sandbox enlarged with 500 fictional attached companies (518 military records);
- a 60-waypoint, 214 km fictional off-road route (Incomplete because it crosses the fixture's nodata hole).

| Operation (ms) | Node, fake IndexedDB | Chromium, IndexedDB |
| --- | ---: | ---: |
| Dataset initialization (manifest validation) | 1.4 | 0.2 |
| Cold load of all 30 pilot tiles (one run) | 4.0 (disk) | 31.3 (HTTP) |
| Warm `ensure` of all tiles (cache hits, no reads) | 0.02 | < 0.1 |
| Point sample | 0.004 | < 0.1 |
| Batch sample, 10,000 pilot points | 33.6 | 26.8 |
| Override lookup, 10,000 points | 1.4 | 1.4 |
| Batch sample with overrides, 10,000 fixture points | 31.7 | 26.6 |
| Long-route assessment (214 km, 66 intervals) | 2.4 | 2.1 |
| Road-route assessment, 518-record formation | 21.6 | 18.9 |
| Road-route assessment, sandbox formation | 0.7 | 0.6 |
| Single-unit (naval) preview | 0.09 | 0.1 |
| Large-formation preview | 7.8 | 6.9 |
| Large-formation preview and commit | 12.0 | 10.8 |
| 20 repeated advances (total) | 300 | 223 |
| First save of the 1.18 MB scenario (one run) | 121 | 254 |
| Granular advance save: root row, execution, journal (one run) | 2.6 | 2.9 |
| Load (one run) | 16.7 | 17.1 |
| Export serialize / import parse and validate | 1.8 / 8.6 | 1.9 / 7.4 |

With a 4-tile cache limit, a 10,000-point batch over the 30-tile pilot gave 1,360 hits and 8,640 *not loaded* misses. Points outside cached tiles report unknown rather than blocking. The road-route cost grows with formation size because every physical mover is evaluated per sample. No Web Worker was introduced: no measured operation reached a frame-blocking range for the sizes above.

The v0.4.0 route benchmark (`node tools/benchmark-routes.mjs`, Node and fake IndexedDB) was rerun for v0.5.0 and for the v0.4.0 baseline in the same session. These are single samples. Repeated v0.5.0 runs varied by up to about 20 %, and the 10,018-feature validation figure varied by up to about 80 %.

| Operation (ms), 1,018 / 10,018 / 50,018 features | v0.4.0 same session | v0.5.0 |
| --- | --- | --- |
| Infrastructure index | 14.6 / 133.9 / 695.7 | 15.4 / 130.0 / 674.5 |
| 100 snap lookups | 32.5 / 26.1 / 95.3 | 53.4 / 46.9 / 161.1 |
| 1,000 route interpolation samples | 8.6 / 7.7 / 8.0 | 16.2 / 16.4 / 15.1 |
| Validate order | 0.78 / 0.96 / 2.32 | 1.21 / 4.74 / 9.68 |
| Parse and validate import | 28.2 / 221.5 / 1,063 | 26.6 / 225.7 / 1,067 |
| Fake IndexedDB initial save | 46.3 / 543.0 / 8,296 | 50.0 / 557.2 / 8,625 |
| Order update and journal append | 0.90 / 0.60 / 0.59 | 1.19 / 0.67 / 0.60 |

Index, import and save times are within run-to-run variation of the baseline. The v0.4.0 report's lower absolute numbers were measured under different machine conditions. Interpolation now computes full route progress, including bearings and the active leg. An O(n²) leg lookup found during this comparison was removed. Validation now recomputes the physical participants of other Ready orders and grows with the number of military records.

In the bundled benchmark, snapping is about 1.5× slower than the baseline. Run directly in Vitest, the v0.4.0 and v0.5.0 `snapCandidates` took the same time (17.9 vs 19.3 ms and 25.5 vs 25.9 ms on 50,000 features), so the difference in the bundled run is not explained yet.

## Decisions without explicit guidance

These are listed in [DECISIONS](DECISIONS.md#analytical-terrain-and-execution-v050):

- the PAAT tile format;
- corrections stored as features;
- the precedence order;
- the 2 km coarse-evidence threshold;
- unknown values never defaulting to 1.0;
- formations moving at the slowest physical mover;
- midpoint sampling at 500 m with a 4,000-sample cap;
- execution position derived from cumulative distance;
- the choice of pilot region.

The default assessment policy is **Warning**. Unknown intervals need an approved provisional speed.

## Deviations, limitations and blockers

- **No hydrography dataset.** Rivers come from scenario features. Seasonal water and vegetation density are part of the schema, but no current dataset supplies them. Hydrography and seasonal datasets are future work.
- **Pilot only.** Analytical coverage is the pilot plus the coarse Natural Earth fallback. No large global rasters were downloaded.
- **Standalone `file://` build.** It cannot fetch pilot tiles; serve `dist/` over HTTP. The fictional fixture works everywhere.
- **No dedicated GeoJSON correction importer.** Corrections travel through the existing GeoJSON import and export. A round-trip test covers this.
- **Midpoint sampling.** Features narrower than the sampling step, such as a narrow strait or a thin ridge, can be missed. Lower `samplingMeters` for detailed routes.
- **Session-only undo.** Undo history is cleared on reload, as elsewhere in the editor.
- **Hosted CI.** It has not run for v0.5.0. Publication waits for the project owner.
- **Licence wording.** The licence attribution needs owner review before release.
- **No blockers** prevented the milestone.

## Remaining technical debt

- The bundle exceeds Vite's chunk advisory; code splitting would help.
- `tools/*.ts` benchmarks are outside the `tsc` include.
- Validation cost grows with record count, because participant groups of all Ready orders are recomputed.
- The unexplained snapping difference in the bundled benchmark should be investigated.
- The UI for mobility profiles is a JSON editor.

## Recommended next milestone

**v0.6.0:** drive this execution engine from regional campaign clocks, with movement scheduling and resource consumption, using the execution records and journal. In parallel, collect owner-approved mobility values and extend analytical coverage with a reproducible tiling pipeline. See [ROADMAP](ROADMAP.md).

# Pacific Atlas v0.4.0 release report

**Manual Route Planning & Movement Orders** adds a local order workspace and map editor for geodesic movement drafts. The fictional Movement sandbox includes a grouped division, an abstract division, mixed road and rail geometry, disconnected infrastructure, alternative plans and a Date Line crossing.

## Changes

- Hierarchical strength now supports report-only, complete modeled and partially modeled formations. Preferred reports cover their subtree and take precedence over covered values. The inspector exposes the direct modeled subtotal and reported coverage. Reported equipment covers its corresponding equipment type.
- Movement subjects resolve the physical root, active participants, passive hosts' passengers and independent organizational descendants. Ground and naval formation positions continue using the same authoritative resolver. Characteristics read through templates and overrides without calculating speed, endurance or resource consumption.
- Movement orders store stable waypoints and legs, mode definitions, planning origin, participant dependencies, captured traces and revision. The editor supports click and numeric placement, waypoint handles, insert/remove/reorder, truncate/reverse, map fitting, route layers, inspection, and route comparison. Duplicate orders receive new identities and return to Draft.
- Screen-space snapping uses a geographic grid over scenario transportation features. The planner can trace partial or reversed line components and continue across shared junctions with successive explicit legs. Captured routes preserve their geometry after source edits. The geodesic domain exposes cumulative distance, position, bearing, mode and remaining distance.
- Draft permits unresolved issues. Ready requires validated connectivity, a compatible subject and mode, valid source references and a current participant snapshot. Incompatible or changed dependencies put stored Ready orders into **Requires review**. Overlapping ready physical subjects are flagged. Acknowledgements cover future departure and source availability warnings. Campaign terrain and land/water feasibility remain unknown in this release.
- Scenario v4 migration retains geography, military records, physical poses, layouts and journal. Granular IndexedDB order writes and journal appends share one revision-checked transaction. Creation and deletion journal entries preserve record state. Scenario branching records its source without rewriting inherited event IDs or their originating scenario IDs.
- Rendering adds independent route layers and waypoint hit targets and restores the edit preview during basemap changes. Configurable military visibility and dispersion keep selected movement subjects inspectable independently of aggregation.

See [movement orders](MOVEMENT_ORDERS.md), [military domain](MILITARY_DOMAIN.md) and [scenario format](DATA_MODEL.md) for workflows and data semantics.

## Validation

- TypeScript, ESLint, production build and standalone build completed locally. The production JavaScript bundle is about 1.54 MB minified and 442 KB gzipped. Vite reports a large chunk advisory.
- All 44 unit tests, 16 Chromium tests and 17 standalone checks passed. The local tests cover legacy migrations, branch provenance, partial strength, ground physical grouping, geodesic tracing, readiness and stale references, journal rollback, conflicts, and saved route undo/redo. Chromium verifies road snapping, railway tracing through a basemap change, Date Line routes and preservation of military state and campaign time.
- GitHub Actions passed for the [v0.3.0 baseline](https://github.com/Guilhermelcb/pw/actions/runs/47199252659) on commit `342611d91e93a3f7073ddf6e5b29fb097501e28d`. The local v0.4.0 commits have no corresponding hosted run.

## Performance

Single local samples on Apple M5, macOS arm64, Node 24.22.3 and Chromium 136.0.7103.25. Each fixture has six orders, a 51-waypoint route and a 501-vertex trace extraction. The largest scenario stores 18.66 MB of portable JSON. Node timings use the standalone domain modules. The persistence timings in the Node table use fake IndexedDB. Chromium ran headless at 1400 × 900 with software WebGL and real browser IndexedDB, with networking disabled. Browser action timings include Playwright and any stated canvas screenshot.

| Domain and fake IndexedDB operation (ms) | 130 records, 1,018 features | 1,030 records, 10,018 features | 5,030 records, 50,018 features |
| --- | ---: | ---: | ---: |
| Infrastructure index | 8.06 | 72.23 | 355.85 |
| 100 snap lookups | 19.47 | 17.68 | 53.40 |
| Trace extraction | 0.82 | 0.69 | 0.66 |
| Resolve movement subject | 0.21 | 0.93 | 3.32 |
| Route length | 0.14 | 0.12 | 0.11 |
| 1,000 route interpolation samples | 5.38 | 4.75 | 4.21 |
| Validate order | 0.47 | 0.60 | 1.30 |
| Serialize export | 1.38 | 11.48 | 65.31 |
| Parse and validate scenario import | 17.34 | 111.46 | 543.08 |
| Fake IndexedDB initial save | 46.78 | 307.71 | 4,578.74 |
| Fake IndexedDB order update and journal append | 0.48 | 0.36 | 0.37 |

| Chromium operation (ms) | 1,018 features | 10,018 features | 50,018 features |
| --- | ---: | ---: | ---: |
| Complete scenario import preview | 129.35 | 444.11 | 1,419.70 |
| Complete scenario import and IndexedDB save | 1,013.29 | 752.24 | 1,110.34 |
| Select a route, open editor and capture canvas | 684.81 | 342.06 | 465.05 |
| Pointer preview and canvas capture | 563.15 | 563.11 | 493.59 |
| Eight-step waypoint drag and canvas capture | 524.84 | 396.45 | 439.66 |

The drag measurement starts after the camera settles and verifies that the waypoint coordinate changed. These are elapsed action measurements. Import preview and first persistence remain the largest costs.

```sh
pnpm build:offline
node tools/benchmark-routes.mjs --browser
```

## Limits and next milestone

- Historical-style data and benchmarks use fictional fixtures. The application marks authoritative terrain and land/water evidence as unavailable. Transportation eligibility is domain-specific and the current lifecycle is local.
- Tracing requires manually selected components. A component index can change when its source is restructured, at which point captured references require review. Small junction gaps use the documented 1 m tolerance. Larger gaps require a separately authored leg. The grid retains broad fallback candidates for long or low-zoom searches.
- Standalone order JSON is an export format. Use complete scenario import for route interchange, including dependencies. Planned departure timestamps are metadata. The journal uses local identity and loaded events. Terrain analytics are the recommended next milestone before evaluating movement speeds, consumption or execution.

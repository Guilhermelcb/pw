# Pacific Atlas v0.6.0 release report

The local release adds continuous surface and crossing checks, a bounded tile reader, date-aware reassessment, and a reproducible regional analytical pipeline. It retains the existing route execution records and portable scenario format.

## Analytical checks

- Indexed surface polygons, holes, MultiPolygons, river centerlines and historical corrections are intersected against geodesic route segments. Analysis splits at boundary distances and highlights problem sections and crossing points on the map. Documented and fictional land blocks the in-game naval route, and modern or coarse evidence is flagged for review.
- Ground analysis checks water polygons and narrow river lines. Author-supplied bridge, ford, ferry and causeway attributes, proximity to a recorded crossing, and effective closure conditions determine applicable checks. A road or railway intersection alone leaves the crossing unverified. Documented water geometry can represent a channel or harbor. Historical corrections can exclude a named modern hydrography feature.
- Historical and campaign corrections apply property by property, including thin polygons between ordinary raster samples. Dataset evidence and resolution guide precedence where valid coverage overlaps. Seasonal observations, wetness and optional vegetation characteristics remain distinct.
- The route sampler requests the assets needed by sampled cells in groups. The tile remains available while its cells are read, even when its LRU entry is evicted. Assessment reports outside coverage, unloaded or loading data, transport or storage failures, invalid data, unsupported versions, and source nodata separately. Successful retries can flag affected incomplete results.
- Readiness compares effective conditions in a corridor along the route. A change in evaluation time alone leaves the assessment current. A preview stops at the next effective boundary and rechecks before proceeding. Existing progress remains in the journal. The step clock is local to a fictional execution. Governing campaign and regional clocks remain a separate milestone.
- The interface adds dataset registration, independent analytical enablement, coverage display and fit, point-level provenance, structured correction and infrastructure properties, and a structured mobility profile editor with a local preview. PAAT v1 carries stronger validation and optional package checksums. Scenario v5 records receive only additive fields.

## Real GIS validation

| Package | Observed result |
| --- | --- |
| Singapore–Johor | Rebuilt all 30 tiles from the cached ESA WorldCover and Copernicus DEM sources. Verified each tile's index, revision, layout and SHA-256. |
| Luzon vectors | Clipped 23 Natural Earth features, including coast and lake polygons. The check confirmed the southern Laguna de Bay sample is inside the lake and the eastern upland sample is outside. |
| Laguna de Bay analytical terrain | Built nine terrain tiles. Encoded elevations were 1 m, 340 m and 227 m at three source-referenced locations. Independently computed source-window means were 1.0 m, 339.1 m and 229.9 m. The WorldCover samples yielded water at the lake and tree cover at both upland points. |
| Laguna de Bay surface water | Built nine JRC water tiles. The lake cell measured 98.5% water occurrence and 100% permanent-water pixels. Both upland checks yielded zero occurrence and permanent-water shares. The sampled cells yielded zero seasonal share. |
| HydroRIVERS Luzon clip | Processed 4,776 reaches from the official Australasia archive and verified the local package checksum. The initial Asia archive returned an empty clip for this footprint. The HydroRIVERS asset stays outside Git and is registered through a local manifest. |

These are comparisons to modern GIS sources. Source licenses, attributions, pinned acquisitions and independent validation commands are in [Terrain datasets](TERRAIN_DATASETS.md). The byte layout and verifier are documented in [PAAT format](PAAT_FORMAT.md).

## Performance

Synthetic routes and network fixtures benchmark geometry and the simulation using Node 24.22.3 on Apple M5, macOS arm64. The regional vector and raster workloads use the new Luzon files. Measurements are elapsed local samples. The filesystem cache may already be warm.

| Workload | Measured |
| --- | ---: |
| Index 23 regional polygons | 57.75 ms |
| Index 15,000 synthetic river features | 582.96 ms |
| Geodesic route validation, 3,854 km | 397.82 ms |
| Coastal vector validation, 312 km | 36.65 ms |
| Ground water validation, 58 km | 9.97 ms |
| Fictional route, two-entry raster cache, cold then warm | 22.00 ms, 7.78 ms |
| Real raster assessment with two cache entries and three tile reads | 68.07 ms including disk |
| Two fictional formations, assessments then previews | 10.34 ms, 6.12 ms |
| Node process peak RSS during benchmark | 269 MiB |

Chromium 136.0.7103.25 ran the established benchmark over loopback Vite HTTP with real IndexedDB. First fetch and decode of all 30 original pilot tiles took 900.1 ms. A warm ensure median was 0.1 ms with zero tile fetches. The browser's 214 km analytical route median was 5.7 ms, and the 518-record fictional formation preview median was 12.9 ms. These measurements cover local computation and storage. They do not measure rendering frame rate or external network throughput.

```sh
pnpm exec vitest run tools/benchmark-terrain-v6.test.ts
node tools/benchmark-terrain-browser.mjs
```

## Engineering decisions and limits

- Segment tests use local geodesic pieces up to 5 km and refine distance at a source edge. Results inherit the accuracy and topology of the source geometry. The current regional coastline uses generalized Natural Earth geometry. Detailed charts, surveyed channel depths and historical shoreline reconstructions are future regional inputs.
- Terrain sampling uses the existing 500 m default as a budget, refines within finer registered rasters, and adds exact vector boundary cuts. Traffic capacity, proxy water depth, inferred bridge presence and weather dynamics are outside the analytical evidence. A crossing point can be considered within 250 m of the route. A documented link and effective availability provide stronger context.
- Regional selection and provenance are explicit. Large source archives remain in the ignored cache. The Python pipeline accepts configured WGS 84 regional bounds, reprojection for raster inputs and pinned source files. The slope converter directly supports geographic source grids. A Date Line preprocessing region can be split into adjacent packages. Theater-wide priority remains adding suitable regional sources.
- JRC observations describe surface water from the published observation periods. Historical swamp, dense forest and other terrain classes can be supplied by corrections. Satellite canopy height, modeled floodplain coverage and additional measurements remain eligible for separately registered sources.
- Broad legacy speed overrides remain readable in imported history. New provisional speed approvals attach to assessed dependencies and obey known naval limits. A documented obstacle remains a blocking scenario condition.

## Validation and CI

TypeScript, lint, 89 unit tests, 24 Chromium tests and 17 standalone domain checks passed. The production and standalone builds succeeded. The new browser checks cover a fictional narrow island that blocks a naval route and Luzon registry controls. The [hosted Editor checks run](https://github.com/Guilhermelcb/pw/actions/runs/47229833245) covers the v0.5.0 baseline `ffe1ee7`. Hosted validation for these local v0.6.0 changes is pending.

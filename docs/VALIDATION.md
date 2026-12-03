# Local editor validation — December 2, 2026

## Project checks

- Strict TypeScript: passed.
- ESLint: passed.
- Unit tests: 15 passed across domain and repository suites.
- Chromium integration tests: 2 passed.
- Vite production build: passed. The JavaScript bundle is about 1.29 MB uncompressed (365 KB gzip), triggering Vite's advisory chunk-size warning.
- Standalone build: regenerated `dist/Pacific-Atlas.html`.
- Standalone embedded-code tests: 14 passed.

The pinned Turf 6.5 package omits its declarations from its exports map. `tsconfig.json` explicitly resolves its shipped declarations. Measurements construct a typed GeoJSON Feature directly, avoiding an unresolved helper re-export.

Validation used the bundled development Node 24.22.3 runtime and installed pnpm 11.25.0. The README's intended toolchain remains Node 22 and pnpm 10.12.1; that exact combination was not tested. The app's default Node executable cannot load Rollup's native module under its macOS library validation restrictions, so these checks used the development Node executable.

Playwright 1.52's ESM loader stalled in this Node 24 environment. Disabling that loader allowed the existing TypeScript tests and config to run using Node's TypeScript support:

```sh
PW_DISABLE_TS_ESM=1 pnpm test:e2e
```

Vite was started separately with the development Node runtime, and the suite reused that server. No production dependency versions were changed for validation.

## Vector workflow

`tests/fixtures/fictional-survey.geojson` contains fictional WGS 84 features, not an actual QGIS export. `tests/browser/vector.spec.ts` verifies:

- Import previews five supported features and two skipped records.
- Point, LineString, Polygon with an interior ring, MultiLineString and MultiPolygon retain geometry and properties, including nested values, numbers, booleans and nulls.
- A Date Line route can be edited, undone and redone without changing its source properties.
- Closing Chromium and relaunching it with the same profile restores the complete saved scenario.
- Layer GeoJSON export retains edited coordinates.
- Complete scenario export/import preserves layers, features and schema version while creating a new local scenario identity.
- The workflow produces no uncaught browser errors.

## Supplied raster

The earlier local test of `NE1_50M_SR_W.tif` confirmed EPSG:4326, global bounds, 10,800 × 5,400 pixels and three RGB bands. Generated XYZ tiles at zooms 0–5 rendered successfully; visibility, opacity, reload persistence and exported raster settings passed. Test artifacts are in ignored `.openai/local/raster-test/`. The tile server was temporary; exported scenario references need that server to be available to render again.

## Remaining acceptance work

- Test a real QGIS vector export; none was supplied or found in Downloads during this run.
- Test a rectified historical raster. The supplied Natural Earth raster is a modern physical reference.
- Measure performance on representative team datasets; the small fictional fixture is a correctness check, not a performance benchmark.

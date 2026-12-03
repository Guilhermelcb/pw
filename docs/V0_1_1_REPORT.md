# Pacific Atlas v0.1.1 technical report

Validated on December 3, 2026, on an Apple M5 Mac with Node 24.22.3, pnpm 11.25.0 and Chromium 136.0.7103.25. The starting checkout was `40a18ed` plus the existing local property editor changes. The lockfile was already tracked and a frozen install succeeded in a fresh temporary dependency directory. The GitHub Actions workflow runs the core checks with local browser fixtures on push and pull request.

## Shipped functionality

- Historical campaign, modern reference and offline basemap modes preserve the working scenario, camera and draft. The historical style uses a physical layer allowlist and selected locality labels. Modern roads, railways and settlements have independent visibility controls.
- OpenFreeMap supplies OpenMapTiles-schema vector tiles derived from OpenStreetMap. Natural Earth supplies the bundled fallback. Mapterhorn supplies 512-pixel Terrarium DEM tiles for optional hillshade. The interfaces display credits for the services and datasets. Geographic reference data is contemporary.
- Historical XYZ sheets have native and display zooms, bounds fitting, Date Line bounds, metadata and independent opacity. They render below editable features and above hillshade. Multiple sheets can share a collection label.
- The renderer updates individual sources, style properties and ordering. Selecting a feature changes paint on the relevant layers. Draft geometry has its own source. The inspector pages feature lists and offers name search in large layers.
- Save failures keep the working copy available for export and recover on retry or a later commit. Switching away from failed edits prompts for confirmation. Concurrent changes still use a transaction and a compare-and-save check, with an explicit conflict state.
- Clean GeoJSON preserves source properties. Atlas-aware GeoJSON additionally carries layers, categories and internal display names. Imports offer name and source mapping. Geometry checks cover ring closure, nonzero area, self-intersection, hole containment and bounded multipart overlap. Coordinates stay in their original WGS 84 representation.
- Category fields cover territorial control, infrastructure, resources, regions and installations. Unmapped properties remain editable. The domain keeps infrastructure junction IDs optional and separate from its rendered geometry.

## Live providers and real data

Live Chromium requests retrieved OpenFreeMap vector tiles at the Philippine Sea camera and a Mapterhorn WebP elevation tile. Both online modes loaded. In the independent deterministic browser suite, an unavailable basemap fell back to Natural Earth and restored the editor overlays. Source links document provider access and licensing. [OpenFreeMap guide](https://openfreemap.org/quick_start/) · [OpenMapTiles schema](https://openmaptiles.org/docs/schema/) · [OpenStreetMap copyright](https://www.openstreetmap.org/copyright) · [Mapterhorn data access](https://mapterhorn.com/data-access/) · [Mapterhorn source attribution](https://mapterhorn.com/attribution/)

| Data | Source and license | Geometry and counts | WGS 84 extent (W, S, E, N) | GeoJSON bytes |
| --- | --- | --- | --- | ---: |
| Manila roads | OpenStreetMap contributors, ODbL | 397 lines, 2,173 positions | 121.00597, 14.59279, 121.02021, 14.60300 | 145,968 |
| Manila railways | OpenStreetMap contributors, ODbL | 6 lines, 262 positions | 120.98068, 14.53838, 121.00073, 14.65465 | 9,414 |
| Manila waterways | OpenStreetMap contributors, ODbL | 3 lines, 26 positions | 121.00260, 14.59019, 121.01619, 14.59735 | 1,502 |
| Manila land use and parks | OpenStreetMap contributors, ODbL | 32 polygons, 506 positions | 121.00944, 14.59425, 121.02002, 14.60220 | 19,228 |
| Philippine islands | Natural Earth 1:50m land, public domain | 42 polygons, 930 positions | 119.72559, 6.41455, 126.17256, 20.84126 | 26,825 |

The source vectors used WGS 84 longitude and latitude. The preparation script assembles OSM ways from node references, keeps the selected modern tags and extracts island polygons from the bundled Natural Earth GeoJSON. All 480 records imported. A road retained its original fields after a vertex insertion and display-name edit. Chromium reopened the same saved document after a full restart. Atlas-aware GeoJSON reimport restored categories and issued fresh IDs where necessary. Fiona 1.10.1 with GDAL 3.9.2 independently opened the exported file as EPSG:4326 GeoJSON with 494 features, including 14 fictional sandbox records. QGIS itself was unavailable on this host.

The supplied Natural Earth shaded relief raster is a modern 10,800 × 5,400 RGB WGS 84 TIFF. Its earlier test rendered XYZ derivatives at zooms 0–5 and checked visibility, opacity and exported settings. This milestone additionally verified raster overzoom, fitting and style switching with controlled XYZ tiles. A rectified historical scan and historical installation point dataset were unavailable for acceptance testing. Neither the Natural Earth image nor live Mapterhorn DEM should be used as evidence of 1941 terrain or infrastructure.

To reproduce the dataset preparation and live check, run the following from the repository root. The input files describe modern geography outside the tracked repository.

```sh
mkdir -p .openai/local/gis-validation
curl -fLsS 'https://api.openstreetmap.org/api/0.6/map?bbox=121.008,14.595,121.017,14.602' -o .openai/local/gis-validation/manila.osm
curl -fLsS 'https://api.openstreetmap.org/api/0.6/map?bbox=120.9810,14.5905,120.9845,14.5960' -o .openai/local/gis-validation/manila-rail.osm
python3 tools/prepare-gis-validation.py .openai/local/gis-validation/manila.osm .openai/local/gis-validation --rail .openai/local/gis-validation/manila-rail.osm
pnpm dev --port 5174 --strictPort
```

From another terminal, run `node tools/check-live-gis.mjs`. Live provider responses and OSM feature counts can change over time.

## Performance

One local run of `node --expose-gc tools/benchmark-gis.mjs` exercised the embedded editor’s domain modules with mixed fictional points, lines, polygons and a 5,000-coordinate route. These timings are measurements of the Node domain path, separate from rendering and IndexedDB.

| Fixture | Coordinates | Scenario bytes | Import | Parse saved JSON | Full clone and validation | GeoJSON export |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 features | 2,800 | 327,759 | 39 ms | 23 ms | 20 ms | 3 ms |
| 10,000 features | 28,000 | 3,305,968 | 286 ms | 184 ms | 198 ms | 12 ms |
| 50,000 features | 140,000 | 16,657,800 | 1,255 ms | 878 ms | 1,067 ms | 68 ms |
| 1 complex line | 5,000 | 148,247 | 20 ms | 10 ms | 11 ms | 2 ms |

The 50,000-feature run increased live heap usage by about 383 MiB before garbage collection. On the separate headless Chromium live GIS run, file preview took 12–139 ms and import through the saved status took 130–272 ms across the five layers. Selection took 198 ms and a keyboard midpoint insertion took 153 ms including browser interaction overhead. The sample supports targeted edits and bounded inspector rendering, and it shows that bulk operations and whole-document storage remain candidates for profiling. It does not establish interactive performance at 50,000 features.

## Run and verify

Run `pnpm install --frozen-lockfile` and `pnpm dev` for the web editor. `pnpm build` produces the production bundle. `pnpm build:offline` regenerates `dist/Pacific-Atlas.html` alongside it. The [README](../README.md) provides the full test commands and Playwright’s Node 24 compatibility setting.

TypeScript, ESLint, 20 unit tests, 7 Chromium browser tests and 17 standalone domain checks passed locally. The built standalone file opened, drew a point and saved with Chromium networking disabled. The Vite production build passed with an advisory warning for the 1.37 MB JavaScript bundle (391 KB gzip). The GitHub Actions workflow is configured for future runs. The release work is local.

## Deferred work

- Contours and hypsometric tinting need separate styling and performance work. MapLibre Contour can generate lines from Terrarium tiles, with neighboring tile reads and worker decoding. Hillshade has a smaller independent integration surface. [MapLibre Contour](https://github.com/onthegomap/maplibre-contour)
- Hosted PMTiles needs MapLibre protocol registration plus archive Range and CORS validation. Historical and vector imports currently use XYZ and GeoJSON respectively. Local raster storage, swipe comparison and embedded georeferencing remain outside the workflow. [Protomaps MapLibre integration](https://docs.protomaps.com/pmtiles/maplibre)
- Large or highly multipart polygons can require QGIS topology review. The editor preserves canonical coordinates and leaves RFC 7946 antimeridian splitting to an explicit external workflow. Short road segments can overlap DOM markers even at high zoom. Keyboard midpoint insertion and the geometry form remain available.
- Source and revision provenance can be made more granular. Topography is a visual reference. Future terrain analysis can sample versioned, approximately 250 m–1 km data derived from sources such as Copernicus DEM, with administrator overrides and independently verified land cover.
- IndexedDB retains complete scenarios and uses timestamp-based revision checks. Profile realistic larger team datasets before introducing normalized storage or worker-based import. Prefer tile-backed read-only layers for large reference datasets.

The next implementation milestone is to define dedicated faction, command and formation records alongside the GIS domain. Validate with an available rectified historical sheet and the team’s production GIS layers before using them as campaign authority.

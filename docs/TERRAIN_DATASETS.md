# Analytical terrain datasets

Analytical terrain is a separate data path from the visual basemap. MapLibre styles, OpenFreeMap tiles and the optional hillshade are only pictures; movement analysis never reads them. A scenario lists the datasets it depends on in `terrain.datasets` (schema v5). Each entry is a **dataset manifest**. Large raster tiles are stored outside the scenario and are fetched on demand.

## Manifest

| Field | Meaning |
| --- | --- |
| `id`, `name`, `revision` | Stable identity. Any revision change makes route assessments that used the dataset stale. |
| `kind` | `raster-tiles`, `vector` or `generated-fixture`. |
| `provides` | The terrain properties the dataset can supply (see [terrain analytics](TERRAIN_ANALYTICS.md)). |
| `evidence` | `Modern baseline`, `Coarse reference`, `Documented`, `Interpreted`, `Provisional`, `Fictional` or `Unknown`. |
| `bounds` | West, south, east, north in degrees. West greater than east crosses the Date Line. |
| `resolutionMeters` | Nominal analytical cell size. Used to decide whether land/water evidence is fine or coarse. |
| `cellDegrees`, `tileCells`, `url` | Raster grid size, tile size in cells and the tile URL template with `{column}` and `{row}`. |
| `sources`, `limitations` | Source names, versions, licences, attribution, observation period, checksums and known limits. |

Order in `terrain.datasets` is precedence order: for each property the first covering dataset that has a value supplies the raw value. Corrections then apply on top (see [historical terrain corrections](HISTORICAL_TERRAIN_CORRECTIONS.md)).

## PAAT raster tiles

Raster datasets use a small binary tile format, **PAAT** (Pacific Atlas analytical tile), decoded by `packages/terrain-data/raster.ts`:

1. A little-endian `uint32` header length.
2. A JSON header: `format: "PAAT"`, `version: 1`, dataset id and revision, tile column and row, west and north edge, `cellDegrees`, columns, rows and band descriptions.
3. Padding to a 4-byte boundary.
4. Each band as a row-major typed array (`int16`, `uint16` or `uint8`) with its own scale, offset and nodata value.

The land-cover band stores one `uint8` per class per cell: the fraction of the cell × 200, so compositions such as 60 % forest and 40 % agricultural are preserved. Nodata is always distinct from zero, and a missing value means unknown. A tile whose dataset id or revision differs from its manifest is rejected.

`RasterTileProvider` loads only the tiles that intersect the requested bounds and keeps them in a bounded least-recently-used cache (96 tiles by default). A point in an unloaded tile reports *not loaded* instead of reading synchronously. A tile that returns HTTP 404 is cached as known nodata. A failed request is reported and retried on the next request. `VectorSurfaceProvider` gives coarse land and water from polygons (the bundled Natural Earth land and lakes, evidence `Coarse reference`). `MemoryTileProvider` serves generated fixtures through the same decoder.

## Bundled data

- **Fictional Kestrel Valley fixture** (`packages/terrain-data/fixture.ts`): generated in memory at 0.01° (about 1.1 km) for 123.8–125.8° E, 16.4–17.9° N. Every value is synthetic. It includes a ridge, wetland, forest, a coast and a deliberate nodata hole. Automated tests and the Terrain & Movement sandbox use it.
- **Natural Earth land and lakes**: global coarse land/water, registered automatically as the lowest-precedence source.
- **Singapore and southern Johor pilot** (`apps/web/public/terrain/singapore-johor-pilot/`): real modern data, described below.

## Singapore and southern Johor pilot

The pilot is a test region, chosen because it is small, its coastline and reclamation history are well known, and it falls in the campaign theatre. It covers 103.5–104.0° E and 1.2–1.8° N. The grid is 0.002° (about 220 m), in 30 tiles of 50 × 50 cells, 2.6 MB in total. Revision `wc2021v200-glo90-d1c7f7c1`.

| Source | Use | Licence |
| --- | --- | --- |
| ESA WorldCover 10 m 2021 v200, tile N00E102 | Land-cover fractions from 576 WorldCover pixels per cell, land fraction, surface class | CC BY 4.0 |
| Copernicus DEM GLO-90 (2021_1 COG), tile N01 E103 | Mean, minimum and maximum elevation, mean and maximum slope, ruggedness (elevation standard deviation) | Copernicus DEM licence (free use with attribution) |

Preparation is reproducible:

```sh
sh tools/terrain/fetch-pilot.sh            # downloads about 40 MB into .terrain-cache/ (ignored by Git) and checks SHA-256
python3 -I tools/terrain/build-pilot.py    # needs numpy; writes the manifest and tiles
```

`tools/terrain/geotiff.py` is a minimal GeoTIFF reader. It reads tiled and striped files with Deflate or LZW compression and horizontal or floating-point predictors. GDAL is not required. The builder classifies a cell as land when at least 90 % of valid pixels are land and as water when at most 10 % are. Cells in between are mixed. Water connected to the pilot boundary is classed as sea or coastal water, and enclosed water as inland water. WorldCover does not separate the two itself. Cells with less than half valid coverage are nodata.

Checks in `tests/unit/pilot.test.ts` decode the committed tiles with the browser decoder. They confirm that Bukit Timah is land above 100 m, that the Singapore Strait is sea, and that central Singapore is urban. They also confirm that Gunung Pulai rises above 300 m with slopes above 10°, and that points outside the bounds are not covered.

**Limitations.** The pilot describes the modern landscape: 2021 land cover and 2011–2015 elevation. GLO-90 is a surface model, so buildings and canopy raise elevation and slope. Modern reclamation along the Singapore coast appears as land. Seasonal water is not provided. Use historical corrections for 1941 conditions. The attribution strings in the manifest follow the providers' published statements; confirm them against the licence texts in `licenses/TERRAIN.txt` before any public release.

To use the pilot, open **Analytical terrain** in the map sidebar and choose **Register Singapore and Johor pilot dataset**. Registration is recorded in the journal. The standalone `file://` build cannot fetch the tiles; serve `dist/` over HTTP or use the development server.

## Adding a dataset

Produce PAAT tiles and a manifest with the same fields, publish them on an HTTP origin the editor can reach, and add the manifest to a scenario through the store's `registerDataset` command (the pilot button is an example). Do not commit large global rasters. Keep source checksums and licences in the manifest.

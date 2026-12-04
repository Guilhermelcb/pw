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

## v0.6.0 regional assets

| Package | Data source | Use and evidence |
| --- | --- | --- |
| Luzon surface | Natural Earth 1:10m land 5.1.1, lakes and river centerlines 5.0.0 | Regional archived vector outlines and coastline warnings. Natural Earth is public domain. [Terms](https://www.naturalearthdata.com/about/terms-of-use/) |
| Laguna de Bay terrain | ESA WorldCover 2021 v200 and Copernicus DEM GLO-90 | Land-cover fractions, mean and extreme elevation, slope, ruggedness at 0.005°. WorldCover uses CC BY 4.0. The DEM uses its public licence with attribution. [WorldCover](https://esa-worldcover.org/), [Copernicus DEM](https://registry.opendata.aws/copernicus-dem/) |
| Laguna de Bay water | JRC Global Surface Water v1.5 occurrence and seasonality source tiles | Modern observation occurrence and seasonal and permanent pixel shares at 0.005°. Source EC JRC/Google. Cite Pekel et al. (2016), DOI 10.1038/nature20584. [Data and use terms](https://global-surface-water.appspot.com/download) |
| Luzon rivers, optional local package | HydroRIVERS v1, Australasia partition | Regional river centerlines with upstream drainage area, stream order and estimated mean discharge where supplied. The published HydroSHEDS v1 licence governs redistribution. [HydroRIVERS](https://www.hydrosheds.org/products/hydrorivers), [Technical documentation and licence](https://data.hydrosheds.org/file/technical-documentation/HydroSHEDS_TechDoc_v1_4.pdf) |

The Luzon vectors are more detailed than the bundled Natural Earth fallback and still have cartographic generalization. GSHHG is a candidate for future detailed charts and uses LGPL according to NOAA. HydroLAKES is available under CC BY 4.0 and would provide more lake geometry with a larger source archive. The current pilot integrates Natural Earth lakes and verifies HydroRIVERS separately. [NOAA GSHHG](https://www.ngdc.noaa.gov/mgg/shorelines/shorelines.html), [HydroLAKES](https://www.hydrosheds.org/products/hydrolakes)

Modern water observations remain provisional for the campaign. Seasonal and permanent shares describe observation categories in the source product. Occurrence is an average of valid source percentages. Intermittency, canopy height, canopy density and floodplain metrics remain unknown unless an appropriate source or historical correction supplies them. WorldCover's vegetation classes retain their source meaning.

### Build a region

Use a Python 3.11+ environment with NumPy, rasterio, Shapely and PyShp. The project includes declarative inventories under `tools/terrain/regions`. List explicit versioned source URLs, SHA-256 values and attribution entries. Source discovery follows publisher catalogs and the selected region inventory. The builder resumes HTTP range downloads where the server permits and reuses files that match the pinned digest. Inputs can be ordinary north-up GeoTIFFs with a supported coordinate system or WGS84 shapefile archives. Use one package per footprint and split Date Line regions into adjacent packages during generation.

```sh
python3 -m pip install numpy rasterio shapely pyshp
python3 tools/terrain/region.py build tools/terrain/regions/luzon-surface.json --cache .terrain-cache/laguna --fetch
python3 tools/terrain/region.py build tools/terrain/regions/laguna-elevation.json --cache .terrain-cache/laguna --fetch
python3 tools/terrain/region.py build tools/terrain/regions/laguna-surface-water.json --cache .terrain-cache/laguna --fetch
python3 tools/terrain/check-luzon.py --cache .terrain-cache/laguna
```

Raw source caches and temporary clips stay out of Git. The three distributed Luzon products together use about 0.6 MB. Source downloads for these products take about 106 MB. The optional river archive adds about 47 MiB and its derived regional result uses about 2.8 MiB. Budget more disk space for temporary Shapefile extraction. Reprojection and aggregation operate one output tile at a time. When packages supply the same property, documented evidence precedes modern sources, finer compatible sources precede coarser sources, and a missing band leaves the property available to another source. Source-specific implications are spelled out in each manifest. The existing Singapore–Johor scripts and grid remain reproducible.

Build and serve the optional licensed river package locally, then register `/terrain/local/luzon-hydrorivers/manifest.json` in Analytical terrain. The HydroRIVERS Asia archive has no reaches in the selected Luzon footprint. Use the Australasia configuration.

```sh
python3 tools/terrain/region.py build tools/terrain/regions/luzon-hydrorivers.json --cache .terrain-cache/laguna --out apps/web/public/terrain/local --fetch
python3 tools/terrain/region.py verify apps/web/public/terrain/local/luzon-hydrorivers/manifest.json
```

Complete scenarios preserve manifest IDs, revisions, asset locations, coverage and checksums. Serve separate regional asset packages under those paths or register explicit HTTPS URLs. The HTTP build's `terrain/local` directory is for local data and the standalone HTML uses its fictional fixture and coarse fallback. A future shared backend can serve immutable revisioned assets over HTTP and keep scenario-level manifest assignments in authenticated storage.

See the [binary format and validation procedure](PAAT_FORMAT.md).

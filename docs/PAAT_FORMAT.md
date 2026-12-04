# PAAT analytical raster format

A PAAT v1 file starts with a 32-bit unsigned little-endian byte count followed by a UTF-8 JSON header. Pad the end of the header with zero bytes to a four-byte boundary. The payload contains one tightly packed block per declared band, in the listed order. Pad each block to a four-byte boundary. A payload with an unexpected length is invalid.

The header identifies the dataset, revision, tile column and row, west and north tile edges, angular cell size, dimensions, and band descriptors. Coordinates are decimal degrees in WGS 84. Tile and cell rows start at the north side and increase southward. Columns increase eastward. Each cell block stores its values in row-major order. A multi-component band interleaves all components of each cell, in the listed order.

Band types are little-endian signed or unsigned 16-bit integers or unsigned 8-bit integers. For a scalar band, the decoded value is the stored integer multiplied by the band scale, plus its offset. The per-band nodata integer is tested before scaling. Surface class values are 0 for land, 1 for inland water, 2 for sea and 3 for mixed. Elevation and ruggedness use metres, slope uses degrees, and fractions use 0–1. Land-cover components use the keys in the manifest taxonomy. The distributed tiles use a fraction scale of 1/200.

The browser verifies dimensions, band uniqueness, format version, expected payload length, address, grid, dataset and revision. A manifest can additionally authenticate each tile with a lowercase SHA-256 value keyed by `column/row`. All three distributed v0.6.0 raster packages have checksums. Earlier v1 manifests without a digest remain readable and receive structural validation. A full-length altered legacy payload may require comparison to its original source.

Use Python 3.11+ to inspect a header and verify an entire package independently.

```sh
python3 tools/terrain/region.py inspect apps/web/public/terrain/laguna-elevation/0/0.paat
python3 tools/terrain/region.py verify apps/web/public/terrain/laguna-elevation/manifest.json
```

Regional generation and cross-checks are described in [Terrain datasets](TERRAIN_DATASETS.md).

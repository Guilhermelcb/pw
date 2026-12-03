#!/bin/sh
# Download the two source rasters of the Singapore and southern Johor pilot (about 40 MB) into a local cache.
# The cache is ignored by Git. Checksums below are the files used for the committed pilot tiles.
set -eu
cache="${1:-.terrain-cache}"
mkdir -p "$cache"
fetch() { [ -f "$cache/$2" ] || curl -sSfL -o "$cache/$2" "$1"; }
fetch https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_N00E102_Map.tif ESA_WorldCover_10m_2021_v200_N00E102_Map.tif
fetch https://copernicus-dem-90m.s3.amazonaws.com/Copernicus_DSM_COG_30_N01_00_E103_00_DEM/Copernicus_DSM_COG_30_N01_00_E103_00_DEM.tif Copernicus_DSM_COG_30_N01_00_E103_00_DEM.tif
cd "$cache"
shasum -a 256 -c <<'SUMS'
24f5c220bc195e2d9e136666901cafad26b8e16790ac19a9a6d7016199c1bfdf  ESA_WorldCover_10m_2021_v200_N00E102_Map.tif
598a0c08b6182c06ec21c2061c66f9d9f1b7a132dd5999de75c13387d17950a3  Copernicus_DSM_COG_30_N01_00_E103_00_DEM.tif
SUMS

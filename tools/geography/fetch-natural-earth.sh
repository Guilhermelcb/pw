#!/bin/sh
# Download Natural Earth 10m roads, railroads and river centerlines (public domain, about 26 MB) into the ignored cache.
# Checksums are the files used for the committed operational network in scenarios/japan-oob/geography/.
set -eu
cache="${1:-.terrain-cache}/natural-earth"
mkdir -p "$cache"
for name in cultural/ne_10m_roads cultural/ne_10m_railroads physical/ne_10m_rivers_lake_centerlines; do
  file="$cache/$(basename "$name").zip"
  [ -f "$file" ] || curl -sSfL -o "$file" "https://naciscdn.org/naturalearth/10m/$name.zip"
  unzip -oq "$file" -d "${file%.zip}"
done
cd "$cache"
shasum -a 256 -c <<'SUMS'
880b235383a1e1ccf33f4ea6f82b6755a2ffbce07e3974e412b43e88fe954ae9  ne_10m_roads.zip
0bce64d1bb7ce1178810f0a341322b0459acb0689a61016259ef38f75abed0a4  ne_10m_railroads.zip
ded71b01870855ccfe19b51f2ec14c9bb48fae23c0e9f3c11974d426433b5c38  ne_10m_rivers_lake_centerlines.zip
SUMS

"""Build the detailed Singapore–Johor coastline from the pinned GSHHG 2.3.7 archive."""
import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile

import shapefile
from shapely import box, make_valid, to_geojson
from shapely.geometry import shape
from shapely.ops import clip_by_rect, unary_union

SOURCE = 'https://github.com/GenericMappingTools/gshhg-gmt/releases/download/2.3.7/gshhg-shp-2.3.7.zip'
SHA = '8dbbe7e071e77e9e75f2d639239099ebca8d5c16d6a07df8169729d49f15cf41'
ID = 'singapore-johor-gshhg'
BOUNDS = (103.45, 1.1, 104.15, 1.65)


def polygons(geometry):
    if geometry.is_empty:
        return
    if geometry.geom_type == 'Polygon':
        yield geometry
    elif geometry.geom_type in ('MultiPolygon', 'GeometryCollection'):
        for part in geometry.geoms:
            yield from polygons(part)


def clip_level(archive, level):
    stem = f'GSHHS_shp/f/GSHHS_f_L{level}'
    w, s, e, n = BOUNDS
    with archive.open(stem + '.shp') as shp, archive.open(stem + '.shx') as shx:
        reader = shapefile.Reader(shp=shp, shx=shx)
        for record in reader.iterShapes():
            left, bottom, right, top = record.bbox
            if left > e or right < w or bottom > n or top < s:
                continue
            clipped = clip_by_rect(shape(record.__geo_interface__), *BOUNDS)
            yield from polygons(make_valid(clipped))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    with args.archive.open('rb') as f:
        if hashlib.file_digest(f, 'sha256').hexdigest() != SHA:
            raise SystemExit('Unexpected GSHHG archive SHA-256')
    args.output.mkdir(parents=True, exist_ok=True)
    with ZipFile(args.archive) as archive:
        land, lakes, islands, ponds = (unary_union(list(clip_level(archive, level))) for level in range(1, 5))
        for name in ('LICENSE.TXT', 'COPYING.LESSERv3'):
            (args.output / name).write_bytes(b'\n'.join(line.rstrip() for line in archive.read(name).splitlines()) + b'\n')
    footprint = box(*BOUNDS)
    # Preserve nested lakes, islands and ponds in the published surface partition.
    land = land.difference(lakes).union(islands.difference(ponds)).intersection(footprint)
    water = lakes.difference(islands).union(ponds).intersection(footprint)
    assert land.is_valid and water.is_valid and land.intersection(water).area < 1e-13
    features = []
    for category, area in [('land', land), ('inland-water', water)]:
        for polygon in sorted(polygons(area), key=lambda item: item.bounds):
            features.append({'type': 'Feature', 'id': f'surface-{len(features)}',
                             'properties': {'surface': category}, 'geometry': json.loads(to_geojson(polygon))})
    payload = json.dumps({'type': 'FeatureCollection', 'features': features}, separators=(',', ':')).encode()
    asset_sha = hashlib.sha256(payload).hexdigest()
    manifest = {
        'id': ID, 'name': 'Singapore–Johor detailed GSHHG coastline', 'revision': asset_sha[:20],
        'kind': 'vector', 'vectorRole': 'surface', 'evidence': 'Modern baseline', 'detailedCoastline': True,
        'bounds': BOUNDS, 'resolutionMeters': 200, 'provides': ['surface', 'landFraction'],
        'url': f'/terrain/{ID}/data.geojson', 'assetSha256': asset_sha,
        'sources': [{'name': 'GSHHG full-resolution shoreline', 'version': '2.3.7', 'license': 'LGPL-3.0-or-later',
                     'attribution': 'Paul Wessel and Walter H. F. Smith, University of Hawaiʻi and NOAA',
                     'url': SOURCE, 'note': f'Source SHA-256 {SHA}. Regional clip derived from levels L1–L4.'}],
        'limitations': ['Full resolution has variable vertex spacing. The 200 m value is indicative, not an accuracy guarantee.',
                        'Modern compilation. Historical waterways, reclamation and navigability require separate evidence.'],
    }
    (args.output / 'data.geojson').write_bytes(payload)
    (args.output / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'{len(features)} valid polygons; {len(payload):,} bytes; SHA-256 {asset_sha}')


if __name__ == '__main__':
    main()

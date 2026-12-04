"""Build the Singapore and southern Johor analytical terrain pilot as PAAT tiles.

Usage (from the repository root, with numpy available):
    python3 -I tools/terrain/build-pilot.py [--cache .terrain-cache] [--out apps/web/public/terrain]

Inputs (downloaded by tools/terrain/fetch-pilot.sh into the cache, never committed):
    ESA WorldCover 10 m 2021 v200, tile N00E102 (CC BY 4.0)
    Copernicus DEM GLO-90, tile N01_00_E103_00 (Copernicus DEM licence)

Output: <out>/singapore-johor-pilot/manifest.json and <out>/singapore-johor-pilot/{column}/{row}.paat.
The analytical grid is 0.002 degrees (about 220 m). Each cell stores land-cover fractions from 576 WorldCover pixels,
land fraction, a surface class, mean/min/max elevation, mean and maximum slope, and ruggedness (elevation standard
deviation) from GLO-90. The values describe the modern landscape (2021 land cover, 2011-2015 elevation). They are not
historical reconstructions; historical differences belong in terrain corrections.
"""
import argparse
import hashlib
import json
import os
import struct
import sys
from collections import deque

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from geotiff import GeoTiff  # noqa: E402

DATASET = 'singapore-johor-pilot'
BOUNDS = (103.5, 1.2, 104.0, 1.8)  # west, south, east, north
CELL = 0.002
TILE = 50
WORLDCOVER = 'ESA_WorldCover_10m_2021_v200_N00E102_Map.tif'
DEM = 'Copernicus_DSM_COG_30_N01_00_E103_00_DEM.tif'
# Analytical taxonomy order (must match packages/domain/terrain/taxonomy.ts terrainClassIds).
CLASSES = ['open-ground', 'grassland', 'scrub', 'agricultural', 'plantation', 'forest', 'dense-forest', 'wetland', 'swamp',
           'mangrove', 'urban', 'bare', 'sand', 'rocky', 'snow-ice', 'inland-water', 'coastal-water', 'open-sea', 'unknown']
# WorldCover code -> analytical class (packages/domain/terrain/taxonomy.ts worldCoverClasses). Water (80) is split below.
WORLDCOVER_CLASSES = {10: 'forest', 20: 'scrub', 30: 'grassland', 40: 'agricultural', 50: 'urban', 60: 'bare', 70: 'snow-ice',
                      90: 'wetland', 95: 'mangrove', 100: 'open-ground'}
SURFACE = {'land': 0, 'inland-water': 1, 'sea': 2, 'mixed': 3}
BANDS = [
    {'name': 'elevationMeters', 'type': 'int16', 'scale': 1, 'offset': 0, 'nodata': -32768},
    {'name': 'elevationMinMeters', 'type': 'int16', 'scale': 1, 'offset': 0, 'nodata': -32768},
    {'name': 'elevationMaxMeters', 'type': 'int16', 'scale': 1, 'offset': 0, 'nodata': -32768},
    {'name': 'slopeDegrees', 'type': 'uint16', 'scale': 0.01, 'offset': 0, 'nodata': 65535},
    {'name': 'slopeMaxDegrees', 'type': 'uint16', 'scale': 0.01, 'offset': 0, 'nodata': 65535},
    {'name': 'ruggedness', 'type': 'uint16', 'scale': 0.1, 'offset': 0, 'nodata': 65535},
    {'name': 'landFraction', 'type': 'uint8', 'scale': 1 / 200, 'offset': 0, 'nodata': 255},
    {'name': 'seasonalWater', 'type': 'uint8', 'scale': 1 / 200, 'offset': 0, 'nodata': 255},
    {'name': 'surface', 'type': 'uint8', 'scale': 1, 'offset': 0, 'nodata': 255},
    {'name': 'landCover', 'type': 'uint8', 'scale': 1 / 200, 'offset': 0, 'nodata': 255, 'components': CLASSES},
]
DTYPES = {'int16': '<i2', 'uint16': '<u2', 'uint8': 'u1'}


def sha256(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b''):
            digest.update(chunk)
    return digest.hexdigest()


def land_cover(cache, columns, rows):
    tiff = GeoTiff(os.path.join(cache, WORLDCOVER))
    per = round(CELL / tiff.pixel[0])
    if abs(per * tiff.pixel[0] - CELL) > 1e-9:
        raise ValueError('WorldCover pixels do not divide the analytical cell.')
    col0, row0, _, _ = tiff.window_for(*BOUNDS)
    pixels = tiff.read_window(col0, row0, columns * per, rows * per)
    blocks = pixels.reshape(rows, per, columns, per).transpose(0, 2, 1, 3).reshape(rows, columns, per * per)
    counts = {code: (blocks == code).sum(axis=2) for code in list(WORLDCOVER_CLASSES) + [80]}
    valid = sum(counts.values())
    return counts, valid, per * per


def sea_connected(water):
    """Water cells connected to the pilot boundary are treated as sea or straits; enclosed water is inland."""
    rows, columns = water.shape
    sea = np.zeros_like(water, dtype=bool)
    queue = deque((y, x) for y in range(rows) for x in (0, columns - 1) if water[y, x])
    queue.extend((y, x) for x in range(columns) for y in (0, rows - 1) if water[y, x])
    for y, x in queue:
        sea[y, x] = True
    while queue:
        y, x = queue.popleft()
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            ny, nx = y + dy, x + dx
            if 0 <= ny < rows and 0 <= nx < columns and water[ny, nx] and not sea[ny, nx]:
                sea[ny, nx] = True
                queue.append((ny, nx))
    return sea


def elevation(cache, columns, rows):
    tiff = GeoTiff(os.path.join(cache, DEM))
    west, south, east, north = BOUNDS
    col0, row0, width, height = tiff.window_for(west - 0.01, south - 0.01, east + 0.01, north + 0.01)
    dem = tiff.read_window(col0, row0, width, height).astype(np.float64)
    if tiff.nodata is not None:
        dem[dem == tiff.nodata] = np.nan
    lat = tiff.origin[1] - (row0 + np.arange(dem.shape[0]) + 0.5) * tiff.pixel[1]
    lon = tiff.origin[0] + (col0 + np.arange(dem.shape[1]) + 0.5) * tiff.pixel[0]
    metres = 111320.0
    dy = tiff.pixel[1] * metres
    dx = tiff.pixel[0] * metres * np.cos(np.radians(lat))[:, None]
    gy, gx = np.gradient(dem, axis=(0, 1))
    slope = np.degrees(np.arctan(np.hypot(gx / dx, gy / dy)))
    cell_x = np.floor((lon - west) / CELL + 1e-9).astype(int)
    cell_y = np.floor((north - lat) / CELL + 1e-9).astype(int)
    out = {key: np.full((rows, columns), np.nan) for key in ('mean', 'min', 'max', 'slope', 'slopeMax', 'rugged')}
    for y in range(rows):
        ys = np.where(cell_y == y)[0]
        for x in range(columns):
            xs = np.where(cell_x == x)[0]
            if not len(ys) or not len(xs):
                continue
            values = dem[np.ix_(ys, xs)]
            slopes = slope[np.ix_(ys, xs)]
            if np.isnan(values).all():
                continue
            out['mean'][y, x] = np.nanmean(values)
            out['min'][y, x] = np.nanmin(values)
            out['max'][y, x] = np.nanmax(values)
            out['slope'][y, x] = np.nanmean(slopes)
            out['slopeMax'][y, x] = np.nanmax(slopes)
            out['rugged'][y, x] = np.nanstd(values)
    return out


def encode(header, values):
    data = json.dumps(header, separators=(',', ':')).encode('utf-8')
    start = (4 + len(data) + 3) // 4 * 4
    parts = [struct.pack('<I', len(data)), data, b'\0' * (start - 4 - len(data))]
    for band in header['bands']:
        raw = np.ascontiguousarray(values[band['name']], dtype=DTYPES[band['type']]).tobytes()
        parts += [raw, b'\0' * ((len(raw) + 3) // 4 * 4 - len(raw))]
    return b''.join(parts)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--cache', default='.terrain-cache')
    parser.add_argument('--out', default='apps/web/public/terrain')
    args = parser.parse_args()
    west, south, east, north = BOUNDS
    columns, rows = round((east - west) / CELL), round((north - south) / CELL)
    counts, valid, total = land_cover(args.cache, columns, rows)
    dem = elevation(args.cache, columns, rows)
    covered = valid >= total * 0.5
    water_share = np.where(valid > 0, counts[80] / np.maximum(valid, 1), np.nan)
    sea = sea_connected(covered & (water_share >= 0.5))
    land = np.where(covered, 1 - water_share, np.nan)
    surface = np.full((rows, columns), 255, np.uint8)
    surface[covered & (land >= 0.9)] = SURFACE['land']
    surface[covered & (land <= 0.1) & sea] = SURFACE['sea']
    surface[covered & (land <= 0.1) & ~sea] = SURFACE['inland-water']
    surface[covered & (land > 0.1) & (land < 0.9)] = SURFACE['mixed']
    fractions = np.zeros((rows, columns, len(CLASSES)), np.float64)
    for code, name in WORLDCOVER_CLASSES.items():
        fractions[:, :, CLASSES.index(name)] += counts[code] / np.maximum(valid, 1)
    # Water pixels in a cell: sea-connected cells and mixed coastal cells use coastal water, enclosed water is inland.
    coastal = sea | (surface == SURFACE['mixed'])
    fractions[:, :, CLASSES.index('coastal-water')] += np.where(coastal, counts[80] / np.maximum(valid, 1), 0)
    fractions[:, :, CLASSES.index('inland-water')] += np.where(~coastal, counts[80] / np.maximum(valid, 1), 0)
    cover = np.rint(fractions * 200)
    cover[~covered] = 255
    # Elevation over water is not meaningful for movement; it is kept because the DEM reports it.
    def scaled(array, scale, nodata, dtype):
        result = np.where(np.isnan(array), nodata, np.rint(array / scale))
        return result.astype(dtype)
    bands = {
        'elevationMeters': scaled(dem['mean'], 1, -32768, np.int16),
        'elevationMinMeters': scaled(dem['min'], 1, -32768, np.int16),
        'elevationMaxMeters': scaled(dem['max'], 1, -32768, np.int16),
        'slopeDegrees': scaled(dem['slope'], 0.01, 65535, np.uint16),
        'slopeMaxDegrees': scaled(dem['slopeMax'], 0.01, 65535, np.uint16),
        'ruggedness': scaled(dem['rugged'], 0.1, 65535, np.uint16),
        'landFraction': scaled(land, 1 / 200, 255, np.uint8),
        'seasonalWater': np.full((rows, columns), 255, np.uint8),
        'surface': surface,
        'landCover': cover.astype(np.uint8),
    }
    revision = 'wc2021v200-glo90-' + hashlib.sha256(json.dumps([BOUNDS, CELL, TILE, CLASSES]).encode()).hexdigest()[:8]
    target = os.path.join(args.out, DATASET)
    os.makedirs(target, exist_ok=True)
    size = 0
    hashes = {}
    for row in range(rows // TILE):
        for column in range(columns // TILE):
            ys, xs = slice(row * TILE, (row + 1) * TILE), slice(column * TILE, (column + 1) * TILE)
            header = {'format': 'PAAT', 'version': 1, 'dataset': DATASET, 'revision': revision, 'column': column, 'row': row,
                      'west': round(west + column * TILE * CELL, 6), 'north': round(north - row * TILE * CELL, 6), 'cellDegrees': CELL,
                      'columns': TILE, 'rows': TILE, 'bands': BANDS}
            values = {name: (array[ys, xs].reshape(-1) if array.ndim == 2 else array[ys, xs].reshape(-1)) for name, array in bands.items()}
            os.makedirs(os.path.join(target, str(column)), exist_ok=True)
            payload = encode(header, values)
            size += len(payload)
            hashes[f'{column}/{row}'] = hashlib.sha256(payload).hexdigest()
            with open(os.path.join(target, str(column), str(row) + '.paat'), 'wb') as handle:
                handle.write(payload)
    manifest = {
        'id': DATASET, 'name': 'Singapore and southern Johor analytical pilot (modern baseline)', 'revision': revision, 'kind': 'raster-tiles',
        'provides': ['surface', 'landFraction', 'landCover', 'elevationMeters', 'elevationMinMeters', 'elevationMaxMeters',
                     'slopeDegrees', 'slopeMaxDegrees', 'ruggedness'],
        'evidence': 'Modern baseline', 'bounds': list(BOUNDS), 'resolutionMeters': 220, 'cellDegrees': CELL, 'tileCells': TILE,
        'url': '/terrain/' + DATASET + '/{column}/{row}.paat', 'classes': CLASSES, 'tileSha256': hashes,
        'sources': [
            {'name': 'ESA WorldCover 10 m 2021 v200', 'version': 'v200', 'license': 'CC BY 4.0',
             'attribution': '© ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium',
             'url': 'https://esa-worldcover.org/', 'observed': '2021', 'note': 'Tile ' + WORLDCOVER + ', sha256 ' + sha256(os.path.join(args.cache, WORLDCOVER))},
            {'name': 'Copernicus DEM GLO-90', 'version': '2021_1 COG', 'license': 'Copernicus DEM licence (free use with attribution)',
             'attribution': 'Produced using Copernicus WorldDEM-90 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved',
             'url': 'https://registry.opendata.aws/copernicus-dem/', 'observed': '2011-2015', 'note': 'Tile ' + DEM + ', sha256 ' + sha256(os.path.join(args.cache, DEM))},
        ],
        'limitations': [
            'Modern landscape: 2021 land cover and 2011-2015 surface elevation, not 1941 conditions.',
            'GLO-90 is a surface model: buildings and tree canopy raise elevation and slope.',
            'WorldCover water does not separate sea from inland water; water connected to the pilot boundary is classed as coastal water.',
            'Modern land reclamation (for example along the Singapore coast) appears as land; correct it with historical terrain corrections.',
            'Seasonal water is not provided.',
        ],
        'createdAt': '2026-12-03T00:00:00.000Z',
    }
    with open(os.path.join(target, 'manifest.json'), 'w') as handle:
        json.dump(manifest, handle, indent=2)
    print(json.dumps({'tiles': (rows // TILE) * (columns // TILE), 'bytes': size, 'cells': rows * columns, 'revision': revision,
                      'covered': int(covered.sum()), 'land': int((surface == 0).sum()), 'sea': int((surface == 2).sum()),
                      'inland': int((surface == 1).sum()), 'mixed': int((surface == 3).sum()),
                      'elevation': [float(np.nanmin(dem['mean'])), float(np.nanmax(dem['mean']))]}))


if __name__ == '__main__':
    main()

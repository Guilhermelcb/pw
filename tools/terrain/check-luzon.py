"""Cross-check the Luzon browser packages against local raster sources and published vector outlines."""
import argparse
import json
from pathlib import Path
import sys

import numpy as np
import rasterio
from rasterio.windows import Window, from_bounds
from shapely.geometry import Point, shape

sys.path.insert(0, str(Path(__file__).resolve().parent))
from region import inspect_tile, verify  # noqa: E402


def cell(package, lon, lat):
    manifest = json.loads((package / 'manifest.json').read_text())
    step, size = manifest['cellDegrees'], manifest['tileCells']
    col = int((lon - manifest['bounds'][0]) / step)
    row = int((manifest['bounds'][3] - lat) / step)
    path = package / str(col // size) / f'{row // size}.paat'
    header = inspect_tile(path)
    raw = path.read_bytes()
    offset = (4 + int.from_bytes(raw[:4], 'little') + 3) // 4 * 4
    width, height = header['columns'], header['rows']
    indices = row % size, col % size
    result = {}
    for band in header['bands']:
        data_type = {'int16': '<i2', 'uint16': '<u2', 'uint8': 'u1'}[band['type']]
        components = band.get('components', [None])
        values = np.frombuffer(raw, data_type, width * height * len(components), offset).reshape(height, width, -1)
        encoded = values[indices]
        result[band['name']] = {key: float(value) * band['scale'] + band['offset'] for key, value in zip(components, encoded, strict=True)
                                if value != band['nodata']}
        offset += (values.nbytes + 3) // 4 * 4
    west, north = header['west'] + indices[1] * step, header['north'] - indices[0] * step
    return result, [west, north - step, west + step, north]


def raw_values(path, bounds):
    with rasterio.open(path) as dataset:
        partial = from_bounds(*bounds, transform=dataset.transform)
        x0, y0 = int(np.ceil(partial.col_off - .5)), int(np.ceil(partial.row_off - .5))
        x1 = int(np.ceil(partial.col_off + partial.width - .5))
        y1 = int(np.ceil(partial.row_off + partial.height - .5))
        return dataset.read(1, window=Window(x0, y0, x1-x0, y1-y0), masked=True).compressed()


def main(root, cache):
    for folder in ['luzon-surface', 'laguna-elevation', 'laguna-surface-water']:
        verify(root / folder / 'manifest.json')
    land = json.loads((root / 'luzon-surface' / 'data.geojson').read_text())['features']
    lakes = [shape(item['geometry']) for item in land if item['properties'].get('surface') == 'inland-water']
    assert any(lake.contains(Point(121.19, 14.19)) for lake in lakes)
    assert not any(lake.contains(Point(121.5, 14.48)) for lake in lakes)
    dem = next(cache.glob('*DEM.tif'))
    cover = next(cache.glob('ESA*Map.tif'))
    occurrence = next(cache.glob('occurrence*.tif'))
    season = next(cache.glob('seasonality*.tif'))
    for name, lon, lat in [('southern lake', 121.19, 14.19), ('uplands', 121.50, 14.48), ('western hills', 121.23, 14.35)]:
        terrain, bounds = cell(root / 'laguna-elevation', lon, lat)
        water, _ = cell(root / 'laguna-surface-water', lon, lat)
        raw_dem, raw_cover = raw_values(dem, bounds), raw_values(cover, bounds)
        raw_occ = raw_values(occurrence, bounds)
        raw_occ = raw_occ[raw_occ <= 100] / 100
        raw_season = raw_values(season, bounds)
        raw_season = raw_season[raw_season <= 12]
        elevation = terrain['elevationMeters'][None]
        occurrence_mean = water['waterOccurrence'][None]
        permanent = water['permanentWater'][None]
        seasonal = water['seasonalWater'][None]
        assert abs(elevation - raw_dem.mean()) < 35
        assert abs(occurrence_mean - raw_occ.mean()) < .08
        assert abs(permanent - (raw_season == 12).mean()) < .08
        assert abs(seasonal - ((raw_season > 0) & (raw_season < 12)).mean()) < .08
        mode = int(np.bincount(raw_cover.astype(int)).argmax())
        print(f'{name} ({lon}, {lat}): elevation {elevation:.0f} m (independent mean {raw_dem.mean():.1f} m); '
              f'WorldCover dominant code {mode}; water occurrence {occurrence_mean:.3f}; permanent {permanent:.3f}; seasonal {seasonal:.3f}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--terrain', type=Path, default=Path('apps/web/public/terrain'))
    parser.add_argument('--cache', type=Path, default=Path('.terrain-cache/laguna'))
    args = parser.parse_args()
    main(args.terrain, args.cache)

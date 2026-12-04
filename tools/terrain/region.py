"""Build or verify regional vector and PAAT packages using a declarative source inventory."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import shutil
import struct
import sys
import tempfile
import urllib.request
import zipfile


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def manifest_sources(entries):
    return [{**entry['credit'], 'url': entry.get('url'), 'note': 'Source SHA-256: ' + entry['sha256']} for entry in entries]


def cached(source, cache, fetch):
    name = source['file']
    if name != Path(name).name:
        raise ValueError('Source inventory needs a cache filename.')
    path = cache / name
    if not path.exists() and fetch:
        cache.mkdir(parents=True, exist_ok=True)
        temp = path.with_suffix(path.suffix + '.part')
        existing = temp.stat().st_size if temp.exists() else 0
        request = urllib.request.Request(source['url'], headers={'Range': f'bytes={existing}-'} if existing else {})
        with urllib.request.urlopen(request, timeout=60) as stream:
            resumes = stream.status == 206 and stream.headers.get('Content-Range', '').startswith(f'bytes {existing}-')
            with temp.open('ab' if existing and resumes else 'wb') as out:
                shutil.copyfileobj(stream, out)
        if digest(temp) != source['sha256']:
            temp.unlink()
            raise ValueError(f'Source checksum mismatch: {name}')
        temp.replace(path)
    if not path.exists() or digest(path) != source['sha256']:
        raise ValueError(f'Source missing or checksum mismatch: {path}')
    return path


def iter_parts(geom, kind):
    if geom.is_empty:
        return
    if geom.geom_type == kind:
        yield geom
    elif hasattr(geom, 'geoms'):
        for part in geom.geoms:
            yield from iter_parts(part, kind)


def clip_vectors(bounds, entries, paths):
    import shapefile
    from shapely import box, make_valid, to_geojson
    from shapely.geometry import shape

    roi = box(*bounds)
    features = []
    for entry, path in zip(entries, paths, strict=True):
        role = entry['role']
        kind = 'LineString' if role == 'river' else 'Polygon'
        options = dict(bbox=bounds)
        with tempfile.TemporaryDirectory() as folder, zipfile.ZipFile(path) as archive:
            # Extract only the three components we intend to read, with local filenames.
            members = {Path(name).suffix.lower(): name for name in archive.namelist()
                       if Path(name).suffix.lower() in ('.shp', '.shx', '.dbf') and not name.startswith('__MACOSX/')}
            if len(members) != 3:
                raise ValueError(f'Missing shapefile components in {path}')
            for ext, name in members.items():
                with archive.open(name) as src, (Path(folder) / ('layer' + ext)).open('wb') as dst:
                    shutil.copyfileobj(src, dst)
            with shapefile.Reader(str(Path(folder) / 'layer'), encodingErrors='replace') as reader:
                for record in reader.iterShapeRecords(**options):
                    source_properties = record.record.as_dict()
                    geom = make_valid(shape(record.shape.__geo_interface__)).intersection(roi)
                    for i, part in enumerate(iter_parts(geom, kind)):
                        props = {k: v for k, v in source_properties.items() if isinstance(v, (str, int, float))}
                        name = props.get('name') or props.get('NAME') or entry['credit']['name']
                        props.update(source=entry['credit']['name'], name=name)
                        if role == 'lake':
                            props['surface'] = 'inland-water'
                        if role == 'river':
                            props['kind'] = 'river'
                            for source, target in [('DIS_AV_CMS', 'meanDischargeM3s'), ('UPLAND_SKM', 'drainageKm2'),
                                                   ('ORD_STRA', 'streamOrder'), ('WIDTH_M', 'widthMeters')]:
                                if isinstance(props.get(source), (int, float)) and props[source] >= 0:
                                    props[target] = props[source]
                        features.append(dict(type='Feature', id=f'{role}-{record.record.oid}-{i}', properties=props,
                                             geometry=json.loads(to_geojson(part))))
    return dict(type='FeatureCollection', features=features)


def raster_window(src, bounds, pad=2):
    import numpy as np
    from rasterio.warp import transform_bounds
    from rasterio.windows import Window, from_bounds
    if not src.crs or src.transform.b != 0 or src.transform.d != 0:
        raise ValueError('Use a georeferenced north-up source raster.')
    src_bounds = transform_bounds('EPSG:4326', src.crs, *bounds)
    window = from_bounds(*src_bounds, transform=src.transform)
    left = max(0, math.floor(window.col_off) - pad)
    top = max(0, math.floor(window.row_off) - pad)
    right = min(src.width, math.ceil(window.col_off + window.width) + pad)
    bottom = min(src.height, math.ceil(window.row_off + window.height) + pad)
    if left >= right or top >= bottom:
        return None, None
    clip = Window(left, top, right - left, bottom - top)
    return src.read(1, window=clip, masked=True).astype(np.float32).filled(np.nan), src.window_transform(clip)


def raster_values(entries, bounds, transform, rows, cols):
    import numpy as np
    import rasterio
    from rasterio.warp import reproject, Resampling
    from importlib.util import spec_from_file_location, module_from_spec

    spec = spec_from_file_location('pilot_tables', Path(__file__).with_name('build-pilot.py'))
    pilot = module_from_spec(spec)
    spec.loader.exec_module(pilot)
    classes = pilot.CLASSES
    band_types = {band['name']: band for band in pilot.BANDS}
    values = {}

    def band(name, data):
        descriptor = band_types.get(name) or dict(name=name, type='uint8', scale=1/200, offset=0, nodata=255)
        finite = np.isfinite(data)
        encoded = np.full(data.shape, descriptor['nodata'], dtype=pilot.DTYPES[descriptor['type']])
        encoded[finite] = np.rint((data[finite] - descriptor['offset']) / descriptor['scale'])
        values[name] = descriptor, encoded

    for role, src in entries:
        raw, from_grid = raster_window(src, bounds)
        if raw is None:
            continue

        def aggregate(data, resampling=Resampling.average):
            dest = np.full((rows, cols), np.nan, dtype=np.float32)
            reproject(data, dest, src_transform=from_grid, src_crs=src.crs, src_nodata=np.nan,
                      dst_transform=transform, dst_crs='EPSG:4326', dst_nodata=np.nan, resampling=resampling)
            return dest

        if role == 'worldcover':
            codes = {**pilot.WORLDCOVER_CLASSES, 80: 'inland-water'}
            valid = np.isin(raw, tuple(codes))
            fractions = np.full((rows, cols, len(classes)), np.nan, dtype=np.float32)
            for i, name in enumerate(classes):
                fractions[:, :, i] = aggregate(np.where(valid, np.isin(raw, [code for code, label in codes.items() if label == name]), np.nan).astype(np.float32))
            wet = fractions[:, :, classes.index('inland-water')]
            band('landCover', fractions)
            band('landFraction', 1 - wet)
            band('surface', np.where(np.isfinite(wet), np.where(wet >= .95, 1, np.where(wet <= .05, 0, 3)), np.nan))
        elif role == 'elevation':
            if src.crs.to_epsg() == 4326 and min(raw.shape) >= 3:
                lat = from_grid.f + from_grid.e * (np.arange(raw.shape[0]) + 0.5)
                dy, dx = np.gradient(raw)
                slope = np.degrees(np.arctan(np.hypot(dy / (-from_grid.e * 111195),
                                                     dx / (from_grid.a * 111195 * np.cos(np.radians(lat))[:, None])))).astype(np.float32)
                band('slopeDegrees', aggregate(slope))
                band('slopeMaxDegrees', aggregate(slope, Resampling.max))
            avg = aggregate(raw)
            band('elevationMeters', avg)
            band('elevationMinMeters', aggregate(raw, Resampling.min))
            band('elevationMaxMeters', aggregate(raw, Resampling.max))
            band('ruggedness', np.sqrt(np.maximum(0, aggregate(raw * raw) - avg * avg)))
        elif role == 'occurrence':
            band('waterOccurrence', aggregate(np.where((raw >= 0) & (raw <= 100), raw / 100, np.nan)))
        elif role == 'seasonality':
            valid = (raw >= 0) & (raw <= 12)
            band('permanentWater', aggregate(np.where(valid, raw == 12, np.nan).astype(np.float32)))
            band('seasonalWater', aggregate(np.where(valid, (raw > 0) & (raw < 12), np.nan).astype(np.float32)))
        else:
            raise ValueError(f'Unknown raster source role: {role}')
    return values


def encode(header, values):
    header = dict(format='PAAT', version=1, **header, bands=[descriptor for descriptor, _ in values.values()])
    raw = json.dumps(header, separators=(',', ':')).encode()
    prefix = struct.pack('<I', len(raw)) + raw
    blocks = [array.tobytes(order='C') for _, array in values.values()]
    return b''.join(block + bytes(-len(block) % 4) for block in [prefix, *blocks])


def build(config, cache, out, fetch):
    from contextlib import ExitStack
    output = out / config['id']
    output.mkdir(parents=True, exist_ok=True)
    manifest = {key: config[key] for key in ['id', 'name', 'bounds', 'evidence', 'resolutionMeters', 'limitations', 'kind']}
    manifest['sources'] = manifest_sources(config['sources'])
    paths = [cached(src, cache, fetch) for src in config['sources']]
    manifest['revision'] = hashlib.sha256(json.dumps(config, sort_keys=True).encode()).hexdigest()[:24]
    w, s, e, n = config['bounds']
    if not (-180 <= w < e <= 180 and -90 <= s < n <= 90):
        raise ValueError('Use a WGS84 region with west less than east. Split regions at the Date Line.')
    base = config.get('assetBase', '/terrain') + '/' + config['id']
    if config['kind'] == 'vector':
        payload = clip_vectors(config['bounds'], config['sources'], paths)
        asset = output / 'data.geojson'
        asset.write_text(json.dumps(payload, separators=(',', ':'), allow_nan=False) + '\n')
        manifest.update(vectorRole=config['vectorRole'], url=base + '/data.geojson',
                        provides=config['provides'], assetSha256=digest(asset))
        print(f"{config['id']}: {len(payload['features'])} vector features")
    else:
        import rasterio
        from rasterio.transform import from_origin
        cell, size = config['cellDegrees'], config['tileCells']
        cols, rows = math.ceil((e-w)/cell - 1e-9), math.ceil((n-s)/cell - 1e-9)
        hashes, provides = {}, set()
        with ExitStack() as stack:
            sources = [(entry['role'], stack.enter_context(rasterio.open(path))) for entry, path in zip(config['sources'], paths, strict=True)]
            for x in range(math.ceil(cols/size)):
                for y in range(math.ceil(rows/size)):
                    lon, lat = w + x * cell * size, n - y * cell * size
                    width, height = min(size, cols - x * size), min(size, rows - y * size)
                    grid = from_origin(lon, lat, cell, cell)
                    values = raster_values(sources, [lon, lat-height*cell, lon+width*cell, lat], grid, height, width)
                    if not values:
                        continue
                    payload = encode(dict(dataset=manifest['id'], revision=manifest['revision'], west=lon, north=lat,
                                          columns=width, rows=height, column=x, row=y, cellDegrees=cell), values)
                    tile = output / str(x) / f'{y}.paat'
                    tile.parent.mkdir(exist_ok=True)
                    tile.write_bytes(payload)
                    hashes[f'{x}/{y}'] = digest(tile)
                    provides.update(values)
        if 'landCover' in provides:
            provides.update(['urbanFraction', 'wetness'])
        if not hashes:
            raise ValueError('The raster sources do not overlap the requested region.')
        manifest.update(provides=sorted(provides), url=base + '/{column}/{row}.paat',
                        cellDegrees=cell, tileCells=size, tileSha256=hashes)
        print(f"{config['id']}: {len(hashes)} tiles, {cols} × {rows} cells")
    (output / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')


def inspect_tile(path):
    raw = path.read_bytes()
    if len(raw) < 8:
        raise ValueError('Truncated tile.')
    size = struct.unpack_from('<I', raw)[0]
    if not 0 < size <= min(len(raw) - 4, 65536):
        raise ValueError('Invalid header length.')
    meta = json.loads(raw[4:4 + size])
    if meta.get('format') != 'PAAT' or meta.get('version') != 1:
        raise ValueError('Expected PAAT version 1.')
    if not all(isinstance(meta[k], int) and 0 < meta[k] <= 2048 for k in ('columns', 'rows')):
        raise ValueError('Invalid dimensions.')
    widths = {'int16': 2, 'uint16': 2, 'uint8': 1}
    payload = sum(math.ceil(meta['columns'] * meta['rows'] * widths[band['type']] *
                            len(band.get('components', [None])) / 4) * 4 for band in meta['bands'])
    if math.ceil((4 + size) / 4) * 4 + payload != len(raw):
        raise ValueError('Invalid payload length.')
    return meta


def verify(path):
    meta = json.loads(path.read_text())
    root = path.parent
    if meta['kind'] == 'vector':
        if digest(root/'data.geojson') != meta['assetSha256']:
            raise ValueError('Vector asset checksum mismatch.')
        print(f"Verified {meta['id']} GeoJSON")
        return
    for key, expected in meta['tileSha256'].items():
        tile = root/(key+'.paat')
        header = inspect_tile(tile)
        if digest(tile) != expected or (header['dataset'], header['revision']) != (meta['id'], meta['revision']) or (
                key != f"{header['column']}/{header['row']}"):
            raise ValueError(f'Checksum, dataset or address mismatch: {tile}')
    print(f"Verified {len(meta['tileSha256'])} tiles for {meta['id']}")


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['build', 'verify', 'inspect'])
    parser.add_argument('file', type=Path)
    parser.add_argument('--cache', type=Path, default=Path('.terrain-cache/regional'))
    parser.add_argument('--out', type=Path, default=Path('apps/web/public/terrain'))
    parser.add_argument('--fetch', action='store_true')
    args = parser.parse_args()
    if args.action == 'build':
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        build(json.loads(args.file.read_text()), args.cache, args.out, args.fetch)
    elif args.action == 'verify':
        verify(args.file)
    else:
        print(json.dumps(inspect_tile(args.file), indent=2))

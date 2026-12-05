#!/usr/bin/env python3
"""Clip Natural Earth 10m roads, railroads and river centerlines to the Japan 1941 operational regions.

Writes one GeoJSON FeatureCollection per layer to scenarios/japan-oob/geography/. The files are ordinary GIS imports:
the scenario builder imports them through the same GeoJSON pipeline administrators use in the editor, and an
administrator can re-import, replace or extend them. Every feature is labeled as a modern baseline.

Usage: sh tools/geography/fetch-natural-earth.sh && python3 -I tools/geography/build-operational-network.py
Only the Python standard library is needed (minimal Shapefile and dBASE readers below).
"""
import json
import os
import struct
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CACHE = os.path.join(ROOT, '.terrain-cache', 'natural-earth')
OUT = os.path.join(ROOT, 'scenarios', 'japan-oob', 'geography')

# Operational regions with substantial deployments in the Japan 1941 OOB (west, south, east, north).
REGIONS = {
    'manchuria-north-china': (113.0, 36.0, 132.0, 50.5),
    'central-china': (111.0, 27.0, 122.5, 36.0),
    'south-china-taiwan': (108.0, 21.0, 122.5, 27.0),
    'indochina-malaya': (98.0, 1.0, 110.0, 17.5),
    'luzon': (119.5, 12.5, 124.5, 19.0),
    'japan-korea': (125.0, 31.0, 142.5, 42.0),
}
SOURCE = 'Natural Earth 10m (public domain), version 5.0.0'


def read_dbf(path):
    with open(path, 'rb') as f:
        header = f.read(32)
        count, header_size, record_size = struct.unpack('<IHH', header[4:12])
        fields = []
        while True:
            descriptor = f.read(32)
            if descriptor[0] == 0x0D:
                break
            name = descriptor[:11].split(b'\0')[0].decode('ascii')
            fields.append((name, descriptor[11:12].decode(), descriptor[16]))
        f.seek(header_size)
        for _ in range(count):
            raw = f.read(record_size)
            row, offset = {}, 1
            for name, kind, size in fields:
                value = raw[offset:offset + size].decode('utf-8', 'replace').strip('\x00 ')
                offset += size
                if kind in 'NF':
                    try:
                        value = float(value) if value else None
                    except ValueError:
                        value = None
                row[name] = value
            yield row


def read_shp(path):
    with open(path, 'rb') as f:
        f.seek(100)
        while True:
            head = f.read(8)
            if len(head) < 8:
                return
            _, length = struct.unpack('>ii', head)
            content = f.read(length * 2)
            shape = struct.unpack('<i', content[:4])[0]
            if shape == 0:
                yield []
                continue
            if shape not in (3, 13, 23):
                raise ValueError('Expected polylines, got shape type %d' % shape)
            parts_count, points_count = struct.unpack('<ii', content[36:44])
            parts = list(struct.unpack('<%di' % parts_count, content[44:44 + 4 * parts_count]))
            base = 44 + 4 * parts_count
            points = [struct.unpack('<dd', content[base + 16 * i: base + 16 * i + 16]) for i in range(points_count)]
            yield [points[start:end] for start, end in zip(parts, parts[1:] + [points_count])]


def inside(point, box):
    return box[0] <= point[0] <= box[2] and box[1] <= point[1] <= box[3]


def clip(line, box):
    """Keep runs of vertices inside the box, plus one vertex on each side so lines reach the boundary."""
    runs, current = [], []
    for i, point in enumerate(line):
        if inside(point, box):
            if not current and i > 0:
                current.append(line[i - 1])
            current.append(point)
        elif current:
            current.append(point)
            runs.append(current)
            current = []
    if current:
        runs.append(current)
    return runs


def simplify(line, tolerance):
    """Douglas-Peucker in degrees; endpoints are kept."""
    if len(line) < 3:
        return line
    keep = [False] * len(line)
    keep[0] = keep[-1] = True
    stack = [(0, len(line) - 1)]
    while stack:
        a, b = stack.pop()
        (x1, y1), (x2, y2) = line[a], line[b]
        dx, dy = x2 - x1, y2 - y1
        norm = (dx * dx + dy * dy) ** 0.5 or 1e-12
        best, index = 0.0, None
        for i in range(a + 1, b):
            x, y = line[i]
            distance = abs(dy * x - dx * y + x2 * y1 - y2 * x1) / norm
            if distance > best:
                best, index = distance, i
        if index is not None and best > tolerance:
            keep[index] = True
            stack += [(a, index), (index, b)]
    return [point for point, kept in zip(line, keep) if kept]


def build(name, layer, select, properties, tolerance=0.01):
    base = os.path.join(CACHE, name, name)
    features = []
    for row, parts in zip(read_dbf(base + '.dbf'), read_shp(base + '.shp')):
        if not parts or not select(row):
            continue
        for region, box in REGIONS.items():
            lines = []
            for part in parts:
                for run in clip(part, box):
                    run = [(round(x, 4), round(y, 4)) for x, y in simplify(run, tolerance)]
                    deduped = [p for i, p in enumerate(run) if i == 0 or p != run[i - 1]]
                    if len(deduped) >= 2:
                        lines.append([list(p) for p in deduped])
            if not lines:
                continue
            geometry = {'type': 'LineString', 'coordinates': lines[0]} if len(lines) == 1 else {'type': 'MultiLineString', 'coordinates': lines}
            props = properties(row)
            props.update({'region': region, 'source': SOURCE, 'confidence': 'Modern baseline', 'evidence': 'Modern baseline',
                          'historicalStatus': 'Unreviewed modern baseline; apply historical corrections separately.'})
            features.append({'type': 'Feature', 'properties': props, 'geometry': geometry})
    features = dissolve(features)
    features.sort(key=lambda item: (item['properties']['region'], item['properties'].get('name') or '', json.dumps(item['geometry'])[:64]))
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, layer + '.geojson')
    with open(path, 'w', encoding='utf-8') as f:
        json.dump({'type': 'FeatureCollection', 'features': features}, f, ensure_ascii=False, separators=(',', ':'))
        f.write('\n')
    print('%s: %d features, %d KB' % (path, len(features), os.path.getsize(path) // 1024))


def dissolve(features):
    """Merge pieces that share region, name, classification and scale rank within a 1-degree cell into one
    MultiLineString. This keeps features editable at an operational scale without thousands of tiny records."""
    groups = {}
    for feature in features:
        geometry = feature['geometry']
        lines = [geometry['coordinates']] if geometry['type'] == 'LineString' else geometry['coordinates']
        first = lines[0][0]
        props = feature['properties']
        key = (props['region'], props.get('name'), props.get('classification'), props.get('naturalEarthScaleRank'),
               int(first[0] // 1), int(first[1] // 1))
        if key in groups:
            groups[key]['lines'].extend(lines)
        else:
            groups[key] = {'properties': props, 'lines': list(lines)}
    merged = []
    for group in groups.values():
        lines = group['lines']
        geometry = {'type': 'LineString', 'coordinates': lines[0]} if len(lines) == 1 else {'type': 'MultiLineString', 'coordinates': lines}
        merged.append({'type': 'Feature', 'properties': group['properties'], 'geometry': geometry})
    return merged


def text(value):
    return value if isinstance(value, str) and value else None


def main():
    if not os.path.isdir(CACHE):
        sys.exit('Run tools/geography/fetch-natural-earth.sh first.')
    build('ne_10m_roads', 'roads', lambda row: row.get('featurecla') == 'Road' and (row.get('type') != 'Unknown' or (row.get('scalerank') or 99) <= 8),
          lambda row: {'name': text(row.get('name')) or text(row.get('label')) or 'Road', 'classification': text(row.get('type')) or 'Unknown',
                       'surface': None, 'condition': 'Unknown', 'naturalEarthScaleRank': row.get('scalerank'), 'country': text(row.get('sov_a3'))})
    build('ne_10m_railroads', 'railways', lambda row: True,
          lambda row: {'name': 'Railway', 'classification': 'Railway', 'condition': 'Unknown', 'naturalEarthScaleRank': row.get('scalerank'),
                       'category': row.get('category'), 'electrified': row.get('electric') == 1})
    build('ne_10m_rivers_lake_centerlines', 'rivers', lambda row: row.get('featurecla') in ('River', 'Lake Centerline'),
          lambda row: {'name': text(row.get('name_en')) or text(row.get('name')) or 'River', 'classification': text(row.get('featurecla')),
                       'naturalEarthScaleRank': row.get('scalerank')}, tolerance=0.006)


if __name__ == '__main__':
    main()

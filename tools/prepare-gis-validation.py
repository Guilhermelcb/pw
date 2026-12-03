"""Convert a small OSM API extract and bundled Natural Earth land into test inputs."""

import argparse
import json
from pathlib import Path
from xml.etree import ElementTree

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('osm', type=Path)
parser.add_argument('out', type=Path)
parser.add_argument('--rail', type=Path, help='Optional OSM extract used for railways only')
args = parser.parse_args()
args.out.mkdir(parents=True, exist_ok=True)

layers = {key: [] for key in ('roads', 'railways', 'waterways', 'areas', 'islands')}
seen = set()
for path in filter(None, (args.osm, args.rail)):
    osm = ElementTree.parse(path).getroot()
    nodes = {node.get('id'): [float(node.get('lon')), float(node.get('lat'))] for node in osm.findall('node')}
    for way in osm.findall('way'):
        tags = {tag.get('k'): tag.get('v') for tag in way.findall('tag')}
        refs = [node.get('ref') for node in way.findall('nd')]
        if len(refs) < 2 or any(ref not in nodes for ref in refs):
            continue
        coords = [nodes[ref] for ref in refs]
        geometry = {'type': 'LineString', 'coordinates': coords}
        if tags.get('railway') in {'rail', 'light_rail', 'subway', 'tram', 'disused'}:
            layer = 'railways'
        elif 'waterway' in tags:
            layer = 'waterways'
        elif len(refs) >= 4 and refs[0] == refs[-1] and ('landuse' in tags or tags.get('leisure') == 'park'):
            layer = 'areas'
            geometry = {'type': 'Polygon', 'coordinates': [coords]}
        elif 'highway' in tags and len(set(refs)) > 1:
            layer = 'roads'
        else:
            continue
        identity = f'osm-way-{way.get("id")}'
        if identity in seen or (path == args.rail and layer != 'railways'):
            continue
        seen.add(identity)
        layers[layer].append({'type': 'Feature', 'id': identity,
                              'properties': {**tags, 'source': 'OpenStreetMap contributors (modern)'},
                              'geometry': geometry})

root = Path(__file__).resolve().parents[1]
land = json.loads((root / 'apps/web/public/geography/land.json').read_text())
for index, feature in enumerate(land['features']):
    shape = feature['geometry']
    if shape['type'] != 'Polygon':
        continue
    if all(118 <= lon <= 127 and 6 <= lat <= 21 for lon, lat, *_ in shape['coordinates'][0]):
        layers['islands'].append({**feature, 'id': f'ne-land-{index}',
                                 'properties': {'source': 'Natural Earth, 1:50m land'}})

metadata = {}
for layer, features in layers.items():
    output = args.out / f'{layer}.geojson'
    output.write_text(json.dumps({'type': 'FeatureCollection', 'features': features}, separators=(',', ':')))
    positions = []
    for feature in features:
        shape = feature['geometry']
        paths = shape['coordinates'] if shape['type'] == 'Polygon' else [shape['coordinates']]
        positions.extend(point for path in paths for point in path)
    bounds = [min(p[0] for p in positions), min(p[1] for p in positions),
              max(p[0] for p in positions), max(p[1] for p in positions)] if positions else None
    metadata[layer] = {'features': len(features), 'positions': len(positions), 'bytes': output.stat().st_size,
                       'geometry': sorted({f['geometry']['type'] for f in features}), 'bounds': bounds}
print(json.dumps(metadata, indent=2))

import maplibregl, { type Map as GLMap, type StyleSpecification } from 'maplibre-gl';
import { displayGeometry, extent } from '../../../packages/domain/gis.js';
import {
  homeCamera,
  type Feature,
  type Scenario,
  type Position,
} from '../../../packages/domain/model.js';
const lines: number[][][] = [];
for (let i = -180; i < 180; i += 5)
  lines.push([
    [i, -85],
    [i, 85],
  ]);
for (let j = -80; j <= 80; j += 5)
  lines.push([
    [-180, j],
    [-60, j],
    [60, j],
    [180, j],
  ]);
const style: StyleSpecification = {
  version: 8,
  sources: {
    land: { type: 'geojson', data: '/geography/land.json' },
    lakes: { type: 'geojson', data: '/geography/lakes.json' },
    grid: {
      type: 'geojson',
      data: {
        type: 'Feature',
        properties: {},
        geometry: { type: 'MultiLineString', coordinates: lines },
      },
    },
  },
  layers: [
    { id: 'sea', type: 'background', paint: { 'background-color': '#284958' } },
    {
      id: 'shelf',
      type: 'line',
      source: 'land',
      paint: { 'line-color': '#3c6270', 'line-width': 14, 'line-opacity': 0.6 },
    },
    {
      id: 'coast',
      type: 'line',
      source: 'land',
      paint: { 'line-color': '#74918b', 'line-width': 3 },
    },
    { id: 'land', type: 'fill', source: 'land', paint: { 'fill-color': '#677b70' } },
    { id: 'lakes', type: 'fill', source: 'lakes', paint: { 'fill-color': '#32535e' } },
    {
      id: 'grid',
      type: 'line',
      source: 'grid',
      paint: {
        'line-color': '#a6c2c3',
        'line-width': 1,
        'line-opacity': 0.16,
        'line-dasharray': [3, 5],
      },
    },
  ],
};
const labels: [string, number, number, string][] = [
  ['PHILIPPINE SEA', 134, 18, 'sea'],
  ['SOUTH CHINA SEA', 113, 14, 'sea'],
  ['EAST CHINA SEA', 125, 29, 'sea'],
  ['PACIFIC OCEAN', 151, 16, 'sea'],
  ['SEA OF JAPAN', 135, 40, 'sea'],
  ['JAPAN', 138, 36, 'land'],
  ['TAIWAN', 120.9, 23.8, 'land'],
  ['PHILIPPINES', 122, 11.3, 'land'],
  ['CHINA', 111, 30, 'land'],
  ['BORNEO', 114, 1, 'land'],
  ['KOREA', 128, 36, 'land'],
  ['MARIANA ISLANDS', 145, 14, 'land'],
  ['Luzon', 120.9, 16.8, 'island'],
  ['Mindanao', 125, 7.5, 'island'],
  ['Kyushu', 131, 32.5, 'island'],
];
export function createMap(el: HTMLElement, cam: Scenario['camera']) {
  const map = new maplibregl.Map({
    container: el,
    style,
    center: [cam.center[0], cam.center[1]],
    zoom: cam.zoom,
    minZoom: 1,
    maxZoom: 16,
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
  });
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
  for (const [name, lon, lat, type] of labels) {
    const e = document.createElement('span');
    e.textContent = name;
    e.className = 'maplabel ' + type;
    new maplibregl.Marker({ element: e }).setLngLat([lon, lat]).addTo(map);
  }
  return map;
}
export function fit(map: GLMap, features: Pick<Feature, 'geometry'>[]) {
  const box = extent(features);
  if (box) map.fitBounds(box, { padding: 55, maxZoom: 9, duration: 350 });
}
export const home = (map: GLMap) => map.easeTo(homeCamera);
export function renderScenario(map: GLMap, s: Scenario, selected: string) {
  const old = map.getStyle();
  for (const l of old.layers.slice().reverse()) if (l.id.startsWith('edit:')) map.removeLayer(l.id);
  for (const id of Object.keys(old.sources)) if (id.startsWith('edit:')) map.removeSource(id);
  for (const layer of [...s.layers].reverse()) {
    if (!layer.visible) continue;
    const id = 'edit:' + layer.id,
      limits = { minzoom: layer.minZoom, maxzoom: layer.maxZoom };
    if (layer.raster) {
      map.addSource(id, {
        type: 'raster',
        tiles: [layer.raster.url],
        tileSize: 256,
        bounds: layer.raster.bounds,
        minzoom: layer.minZoom,
        maxzoom: layer.maxZoom,
      });
      map.addLayer({
        id,
        type: 'raster',
        source: id,
        ...limits,
        paint: { 'raster-opacity': layer.opacity },
      });
      continue;
    }
    map.addSource(id, {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: s.features
          .filter((f) => f.layerId === layer.id)
          .map((f) => ({
            type: 'Feature',
            id: f.id,
            geometry: displayGeometry(f.geometry),
            properties: {
              fid: f.id,
              color: f.id === selected ? '#fff1c7' : f.color ?? layer.color,
            },
          })),
      },
    });
    map.addLayer({
      id: id + ':area',
      source: id,
      type: 'fill',
      ...limits,
      filter: ['==', ['geometry-type'], 'Polygon'],
      paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.22 * layer.opacity },
    });
    map.addLayer({
      id: id + ':line',
      source: id,
      type: 'line',
      ...limits,
      filter: ['!=', ['geometry-type'], 'Point'],
      paint: {
        'line-color': ['get', 'color'],
        'line-opacity': layer.opacity,
        'line-width': 2,
        'line-dasharray': layer.kind === 'Sea lanes' ? [3, 2] : [1],
      },
    });
    map.addLayer({
      id: id + ':point',
      type: 'circle',
      source: id,
      ...limits,
      filter: ['==', ['geometry-type'], 'Point'],
      paint: {
        'circle-color': ['get', 'color'],
        'circle-radius': 5.5,
        'circle-stroke-width': 2,
        'circle-stroke-color': '#243a43',
        'circle-opacity': layer.opacity,
        'circle-stroke-opacity': layer.opacity,
      },
    });
  }
}
export function renderDraft(map: GLMap, p: Position[], closed: boolean) {
  for (const id of ['draft-point', 'draft-line', 'draft-fill'])
    if (map.getLayer(id)) map.removeLayer(id);
  if (map.getSource('draft')) map.removeSource('draft');
  if (!p.length) return;
  const features: GeoJSON.Feature[] = p.map((c) => ({
    type: 'Feature',
    properties: {},
    geometry: { type: 'Point', coordinates: c },
  }));
  if (p.length > 1)
    features.unshift({
      type: 'Feature',
      properties: {},
      geometry: displayGeometry(
        closed && p.length >= 3
          ? { type: 'Polygon', coordinates: [[...p, p[0]]] }
          : { type: 'LineString', coordinates: p }
      ),
    });
  map.addSource('draft', { type: 'geojson', data: { type: 'FeatureCollection', features } });
  map.addLayer({
    id: 'draft-fill',
    type: 'fill',
    source: 'draft',
    filter: ['==', ['geometry-type'], 'Polygon'],
    paint: { 'fill-color': '#f1b777', 'fill-opacity': 0.18 },
  });
  map.addLayer({
    id: 'draft-line',
    type: 'line',
    source: 'draft',
    filter: ['!=', ['geometry-type'], 'Point'],
    paint: { 'line-color': '#f1b777', 'line-width': 2 },
  });
  map.addLayer({
    id: 'draft-point',
    type: 'circle',
    source: 'draft',
    filter: ['==', ['geometry-type'], 'Point'],
    paint: {
      'circle-radius': 4,
      'circle-color': '#fff5db',
      'circle-stroke-width': 2,
      'circle-stroke-color': '#bf8b51',
    },
  });
}

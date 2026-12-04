import type { ExpressionSpecification, FilterSpecification, GeoJSONSource, Map as GLMap } from 'maplibre-gl';
import type { Feature, FeatureCollection, Geometry } from 'geojson';
import { atDistance, continuousLine, routeMetrics, sliceRoute } from '../../../../packages/domain/movement/geometry.js';
import type { Location } from '../../../../packages/domain/military/positions.js';
import type { MovementOrder } from '../../../../packages/domain/movement/schema.js';
import type { SnapCandidate } from '../../../../packages/domain/movement/infrastructure.js';

function feature(id: string, geometry: Geometry, properties: Record<string, string | number | boolean>): Feature {
  return { type: 'Feature', id, geometry, properties };
}
const routeColor: ExpressionSpecification = ['match', ['get', 'state'], 'Ready', '#70d5bd', 'Requires review', '#ff995e',
  'Cancelled', '#9198a4', 'Preview', '#fcdb86', '#b8caff'];
const color = { preview: '#fcdb86' };
function put(map: GLMap, id: string, features: Feature[]) {
  const collection: FeatureCollection = { type: 'FeatureCollection', features };
  const source = map.getSource<GeoJSONSource>(id);
  if (source) source.setData(collection);
  else map.addSource(id, { type: 'geojson', data: collection });
}

function routeFeatures(order: MovementOrder, state: string, selected: boolean) {
  const route = routeMetrics(order);
  const featureList: Feature[] = [];
  for (const { leg, vertices, start, length } of route.legs) {
    if (vertices.length < 2) continue;
    const shared = { orderId: order.id, state, selected, mode: leg.mode };
    featureList.push(feature(order.id + ':' + leg.id, { type: 'LineString', coordinates: continuousLine(vertices) }, shared));
    const direction = atDistance(order, start + length * 0.55);
    if (direction && length > 100) featureList.push(feature(order.id + ':' + leg.id + '-heading',
      { type: 'Point', coordinates: direction.point }, { ...shared, marker: 'direction', bearing: direction.bearing }));
  }
  for (const [i, waypoint] of order.waypoints.entries()) {
    if (!selected && i > 0 && i < order.waypoints.length - 1) continue;
    featureList.push(feature(order.id + ':' + waypoint.id, { type: 'Point', coordinates: waypoint.coordinates },
      { orderId: order.id, state, selected, waypointId: waypoint.id, marker: 'waypoint', terminal: !i || i === order.waypoints.length - 1 }));
  }
  return featureList;
}

export function drawOrders(map: GLMap, orders: { order: MovementOrder; state: string }[], selected: string, draft?: MovementOrder) {
  const id = 'movement-orders';
  if (!map.getSource(id) && !orders.length && !draft) return;
  put(map, id, [...orders.flatMap(({ order, state }) => order.id === draft?.id ? [] : routeFeatures(order, state, order.id === selected)),
    ...(draft ? routeFeatures(draft, 'Preview', true) : [])]);
  if (map.getLayer('route:lines')) return;
  const before = map.getStyle().layers.find((layer) => layer.id.startsWith('military:') || layer.id.startsWith('draft'))?.id;
  const lineFilter: FilterSpecification = ['==', ['geometry-type'], 'LineString'];
  map.addLayer({ id: 'route:lines', type: 'line', source: id, filter: lineFilter,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': routeColor, 'line-width': ['case', ['get', 'selected'], 4, 2],
      'line-opacity': ['case', ['==', ['get', 'state'], 'Cancelled'], 0.45, 0.94] } }, before);
  map.addLayer({ id: 'route:mode', type: 'line', source: id, filter: ['all', lineFilter, ['in', ['get', 'mode'], ['literal', ['road', 'railway', 'sea-lane', 'navigable-river']]]],
    paint: { 'line-color': ['match', ['get', 'mode'], 'railway', '#e875c6', 'road', '#efb36d', 'navigable-river', '#85dbff', '#8ca6fa'],
      'line-width': 1.7, 'line-dasharray': [2, 2] } }, before);
  const bitmap = document.createElement('canvas');
  bitmap.width = bitmap.height = 14;
  const ctx = bitmap.getContext('2d');
  if (ctx && !map.hasImage('movement-bearing')) {
    ctx.strokeStyle = '#fff3cc';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(2, 11); ctx.lineTo(7, 3); ctx.lineTo(12, 11); ctx.stroke();
    map.addImage('movement-bearing', ctx.getImageData(0, 0, 14, 14));
  }
  map.addLayer({ id: 'route:direction', type: 'symbol', source: id,
    filter: ['all', ['==', ['get', 'marker'], 'direction'], ['get', 'selected']],
    layout: { 'icon-image': 'movement-bearing', 'icon-allow-overlap': true,
      'icon-rotation-alignment': 'map', 'icon-rotate': ['get', 'bearing'] } }, before);
  map.addLayer({ id: 'route:handles', type: 'circle', source: id, filter: ['==', ['get', 'marker'], 'waypoint'],
    paint: { 'circle-color': routeColor, 'circle-stroke-color': '#192735', 'circle-stroke-width': 2,
      'circle-radius': ['case', ['get', 'terminal'], 6, 4] } });
}

export function drawSnap(map: GLMap, snap?: SnapCandidate, from?: Location) {
  const id = 'movement-cursor';
  if (!snap && !map.getSource(id)) return;
  put(map, id, snap ? [
    ...(from ? [feature('cursor-leg', { type: 'LineString', coordinates: continuousLine([from, snap.coordinates]) }, {})] : []),
    feature('cursor', { type: 'Point', coordinates: snap.coordinates }, {}),
  ] : []);
  if (!map.getLayer('route:cursor')) {
    map.addLayer({ id: 'route:cursor-line', type: 'line', source: id, filter: ['==', ['geometry-type'], 'LineString'],
      paint: { 'line-color': color.preview, 'line-width': 2, 'line-dasharray': [2, 2] } });
    map.addLayer({ id: 'route:cursor', type: 'circle', source: id, filter: ['==', ['geometry-type'], 'Point'],
      paint: { 'circle-radius': 9, 'circle-opacity': 0, 'circle-stroke-color': color.preview, 'circle-stroke-width': 2 } });
  }
}

export type ProgressDisplay = { order: MovementOrder; distance: number; status: string };
export type PreviewDisplay = { order: MovementOrder; from: number; to: number; position: Location; blocked?: boolean };
/** Traversed portions of executed routes, plus an uncommitted preview segment and its end position. */
export function drawProgress(map: GLMap, items: ProgressDisplay[], preview?: PreviewDisplay) {
  const id = 'movement-progress';
  if (!map.getSource(id) && !items.length && !preview) return;
  const features: Feature[] = [];
  for (const { order, distance, status } of items) {
    const line = sliceRoute(order, 0, distance);
    if (line.length >= 2) features.push(feature(order.id + ':done', { type: 'LineString', coordinates: continuousLine(line) }, { kind: 'traversed', status }));
  }
  if (preview) {
    const line = sliceRoute(preview.order, preview.from, preview.to);
    if (line.length >= 2) features.push(feature('preview-line', { type: 'LineString', coordinates: continuousLine(line) }, { kind: 'preview', status: 'Preview' }));
    features.push(feature('preview-point', { type: 'Point', coordinates: preview.position }, { kind: 'preview-point', blocked: !!preview.blocked }));
  }
  put(map, id, features);
  if (map.getLayer('route:traversed')) return;
  map.addLayer({ id: 'route:traversed', type: 'line', source: id, filter: ['==', ['get', 'kind'], 'traversed'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['match', ['get', 'status'], 'Cancelled', '#9198a4', '#ffffff'], 'line-width': 5, 'line-opacity': 0.75 } });
  map.addLayer({ id: 'route:preview', type: 'line', source: id, filter: ['==', ['get', 'kind'], 'preview'],
    paint: { 'line-color': color.preview, 'line-width': 5, 'line-dasharray': [1, 1] } });
  map.addLayer({ id: 'route:preview-point', type: 'circle', source: id, filter: ['==', ['get', 'kind'], 'preview-point'],
    paint: { 'circle-radius': 8, 'circle-color': ['case', ['get', 'blocked'], '#ff995e', color.preview], 'circle-stroke-color': '#192735', 'circle-stroke-width': 2 } });
}

export function drawObstacles(map: GLMap, order?: MovementOrder, diagnostics: readonly {
  from?: number; to?: number; code: string; severity: string;
}[] = []) {
  const id = 'movement-obstacles';
  const items = diagnostics.filter((item) => item.from !== undefined && /^(naval-land|ground-water|river-crossing)/.test(item.code));
  if (!items.length && !map.getSource(id)) return;
  const features = order ? items.flatMap((item, i) => {
    const line = sliceRoute(order, item.from!, item.to ?? item.from!);
    const focus = atDistance(order, item.from!)?.point;
    return line.length >= 2 ? [feature('obstacle-' + i, { type: 'LineString', coordinates: continuousLine(line) }, { severity: item.severity })]
      : focus ? [feature('obstacle-' + i, { type: 'Point', coordinates: focus }, { severity: item.severity })] : [];
  }) : [];
  put(map, id, features);
  if (map.getLayer('route:obstacle')) return;
  const paint: ExpressionSpecification = ['case', ['==', ['get', 'severity'], 'error'], '#ff585f', '#ffb65b'];
  map.addLayer({ id: 'route:obstacle', type: 'line', source: id, filter: ['==', ['geometry-type'], 'LineString'],
    paint: { 'line-color': paint, 'line-width': 6, 'line-opacity': 0.9, 'line-dasharray': [1, 1] } });
  map.addLayer({ id: 'route:crossing', type: 'circle', source: id, filter: ['==', ['geometry-type'], 'Point'],
    paint: { 'circle-color': paint, 'circle-stroke-color': '#192735', 'circle-stroke-width': 2, 'circle-radius': 6 } });
}

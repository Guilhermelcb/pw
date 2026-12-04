import type { GeoJSONSource, Map as GLMap } from 'maplibre-gl';
import type { Feature, FeatureCollection } from 'geojson';
import type { Scenario } from '../../../../packages/domain/model.js';
import type { Location } from '../../../../packages/domain/military/positions.js';
import { continuousLine } from '../../../../packages/domain/movement/geometry.js';
import type { MissionPlan } from '../../../../packages/domain/aviation/flight.js';
import { geodesicCircle, type RangeRing } from '../../../../packages/domain/aviation/overlays.js';
import { missionPosition } from '../../../../packages/domain/aviation/execution.js';

const sourceId = 'aviation';
export const aviationPointLayer = 'aviation:aircraft';
const statusColor: Record<string, string> = { Draft: '#9aa6b2', Validated: '#c9b27c', Scheduled: '#d8a85b', Active: '#7fd1ff', Interrupted: '#ff7a6b',
  Completed: '#7fbf9f', Cancelled: '#6c7680' };
const ringColor: Record<string, string> = { 'Ferry range': '#c39bd3', 'Combat radius': '#f0b45b', 'Mission reach': '#7fbf9f', 'Remaining endurance': '#7fd1ff' };

export type AviationDisplay = {
  show: boolean; selectedMission?: string; plans: Map<string, MissionPlan>; rings: RangeRing[]; draft?: Location[]; zoom: number;
};

function label(map: GLMap, text: string, color: string) {
  const id = 'aviation-label:' + color + ':' + text;
  if (map.hasImage(id)) return id;
  const canvas = document.createElement('canvas'), context = canvas.getContext('2d')!;
  context.font = '600 11px system-ui, sans-serif';
  const width = Math.ceil(context.measureText(text).width) + 10;
  canvas.width = width * 2; canvas.height = 18 * 2;
  context.scale(2, 2);
  context.fillStyle = 'rgba(17, 30, 38, 0.86)';
  context.fillRect(0, 0, width, 18);
  context.fillStyle = color;
  context.font = '600 11px system-ui, sans-serif';
  context.textBaseline = 'middle';
  context.fillText(text, 5, 9.5);
  map.addImage(id, { width: canvas.width, height: canvas.height, data: new Uint8Array(context.getImageData(0, 0, canvas.width, canvas.height).data.buffer) }, { pixelRatio: 2 });
  return id;
}

/**
 * Air missions, operating areas, aircraft positions, recovery destinations and range overlays, derived from scenario
 * state. One symbol per mission represents its aircraft: aircraft are never drawn individually.
 */
export function drawAviation(map: GLMap, s: Scenario, display: AviationDisplay) {
  const features: Feature[] = [];
  const strategic = display.zoom < 5;
  if (display.show) for (const mission of s.aviation.missions) {
    if (mission.status === 'Cancelled') continue;
    const selected = mission.id === display.selectedMission, color = statusColor[mission.status];
    const plan = display.plans.get(mission.id);
    const live = missionPosition(mission);
    const flown = mission.flight?.track ?? [];
    // Strategic zoom shows live missions and the selection; routes of other missions appear when zoomed in.
    if (strategic && !selected && !live) continue;
    const route = mission.status === 'Draft' || mission.status === 'Validated' || mission.status === 'Scheduled' ? plan?.track : undefined;
    if (route && route.length > 1) features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: continuousLine(route) },
      properties: { kind: 'route', color, selected, planned: true } });
    if (flown.length > 1) features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: continuousLine(flown) }, properties: { kind: 'route', color, selected, planned: false } });
    const area = mission.waypoints.at(-1);
    if (area && mission.areaRadiusKm && (selected || !strategic))
      features.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [geodesicCircle(area, mission.areaRadiusKm * 1000, 64)] }, properties: { kind: 'area', color, selected } });
    if (live) features.push({ type: 'Feature', id: mission.id, geometry: { type: 'Point', coordinates: live },
      properties: { kind: 'aircraft', missionId: mission.id, color, selected, label: !strategic || selected
        ? label(map, '✈ ' + mission.name + ' · ' + mission.allocations.reduce((sum, item) => sum + item.quantity, 0) + ' · ' + (mission.flight?.phase ?? ''), color) : undefined } });
    if (selected && plan?.recovery) features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: plan.recovery.position },
      properties: { kind: 'recovery', color: '#fff1c7', label: label(map, 'Planned recovery · ' + (plan.recovery.basis ?? ''), '#fff1c7') } });
    if (selected) mission.waypoints.forEach((point, i) => features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: point },
      properties: { kind: 'waypoint', color, label: label(map, String(i + 1), color) } }));
  }
  if (display.show && display.draft?.length) {
    if (display.draft.length > 1) features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: continuousLine(display.draft) },
      properties: { kind: 'route', color: '#fff1c7', selected: true, planned: true } });
    features.push(...display.draft.map((point, i): Feature => ({ type: 'Feature', geometry: { type: 'Point', coordinates: point },
      properties: { kind: 'waypoint', color: '#fff1c7', label: label(map, String(i + 1), '#fff1c7') } })));
  }
  for (const ring of display.show ? display.rings : []) {
    const color = ringColor[ring.kind];
    features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: ring.ring }, properties: { kind: 'ring', color, provisional: ring.provisional } });
    const top = ring.ring[0];
    features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: top }, properties: { kind: 'ring-label', color, label: label(map, ring.label, color) } });
  }
  const collection: FeatureCollection = { type: 'FeatureCollection', features };
  const source = map.getSource<GeoJSONSource>(sourceId);
  if (source) { source.setData(collection); return; }
  if (!features.length) return;
  map.addSource(sourceId, { type: 'geojson', data: collection });
  map.addLayer({ id: 'aviation:area', type: 'fill', source: sourceId, filter: ['==', ['get', 'kind'], 'area'],
    paint: { 'fill-color': ['get', 'color'], 'fill-opacity': ['case', ['get', 'selected'], 0.18, 0.08] } });
  map.addLayer({ id: 'aviation:ring', type: 'line', source: sourceId, filter: ['==', ['get', 'kind'], 'ring'],
    paint: { 'line-color': ['get', 'color'], 'line-width': 1.6, 'line-opacity': 0.9, 'line-dasharray': [2, 2] } });
  map.addLayer({ id: 'aviation:planned', type: 'line', source: sourceId, filter: ['all', ['==', ['get', 'kind'], 'route'], ['==', ['get', 'planned'], true]],
    paint: { 'line-color': ['get', 'color'], 'line-width': ['case', ['get', 'selected'], 3, 1.6], 'line-opacity': 0.9, 'line-dasharray': [3, 2] } });
  map.addLayer({ id: 'aviation:flown', type: 'line', source: sourceId, filter: ['all', ['==', ['get', 'kind'], 'route'], ['==', ['get', 'planned'], false]],
    paint: { 'line-color': ['get', 'color'], 'line-width': ['case', ['get', 'selected'], 3.5, 2], 'line-opacity': 0.95 } });
  map.addLayer({ id: 'aviation:waypoint', type: 'circle', source: sourceId, filter: ['==', ['get', 'kind'], 'waypoint'],
    paint: { 'circle-color': '#17262d', 'circle-stroke-color': ['get', 'color'], 'circle-stroke-width': 2, 'circle-radius': 6 } });
  map.addLayer({ id: 'aviation:recovery', type: 'circle', source: sourceId, filter: ['==', ['get', 'kind'], 'recovery'],
    paint: { 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': ['get', 'color'], 'circle-stroke-width': 2.5, 'circle-radius': 10 } });
  map.addLayer({ id: aviationPointLayer, type: 'circle', source: sourceId, filter: ['==', ['get', 'kind'], 'aircraft'],
    paint: { 'circle-color': ['get', 'color'], 'circle-stroke-color': ['case', ['get', 'selected'], '#fff1c7', '#17262d'], 'circle-stroke-width': ['case', ['get', 'selected'], 3, 2],
      'circle-radius': 8 } });
  map.addLayer({ id: 'aviation:labels', type: 'symbol', source: sourceId, filter: ['has', 'label'],
    layout: { 'icon-image': ['get', 'label'], 'icon-offset': [0, -18], 'icon-allow-overlap': false, 'icon-optional': true } });
}

import type { GeoJSONSource, Map as GLMap } from 'maplibre-gl';
import type { Feature, FeatureCollection } from 'geojson';
import type { IntelligenceContact } from '../../../../packages/shared-campaign/play.js';
import { geodesicCircle } from '../../../../packages/domain/aviation/overlays.js';
import { continuousLine } from '../../../../packages/domain/movement/geometry.js';
import type { Location } from '../../../../packages/domain/military/positions.js';

const sourceId = 'intelligence';
export const intelPointLayer = 'intel:contacts';
const confidenceColor: Record<string, string> = { Confirmed: '#ff7a6b', Probable: '#f0a35b', Possible: '#e6cf6f', Doubtful: '#b9a8d6' };

function label(map: GLMap, text: string, color: string) {
  const id = 'intel-label:' + color + ':' + text;
  if (map.hasImage(id)) return id;
  const canvas = document.createElement('canvas'), context = canvas.getContext('2d')!;
  context.font = 'italic 600 11px system-ui, sans-serif';
  const width = Math.ceil(context.measureText(text).width) + 12;
  canvas.width = width * 2; canvas.height = 18 * 2;
  context.scale(2, 2);
  context.fillStyle = 'rgba(40, 22, 22, 0.88)';
  context.fillRect(0, 0, width, 18);
  context.strokeStyle = color;
  context.setLineDash([3, 2]);
  context.strokeRect(0.5, 0.5, width - 1, 17);
  context.fillStyle = color;
  context.font = 'italic 600 11px system-ui, sans-serif';
  context.textBaseline = 'middle';
  context.fillText(text, 6, 9.5);
  map.addImage(id, { width: canvas.width, height: canvas.height, data: new Uint8Array(context.getImageData(0, 0, canvas.width, canvas.height).data.buffer) }, { pixelRatio: 2 });
  return id;
}

/**
 * Intelligence contacts as reports, distinct from friendly symbols: a dashed accuracy area, a hollow diamond and an
 * italic label with the observation time. Contacts are drawn where they were reported, never where units are.
 */
export function drawIntelligence(map: GLMap, contacts: IntelligenceContact[], selected?: string, draft?: Location[]) {
  if (!map.getSource(sourceId) && !contacts.length && !draft?.length) return;
  const features: Feature[] = [];
  for (const contact of contacts) {
    if (!contact.reportedPosition || contact.status !== 'Active') continue;
    const color = confidenceColor[contact.confidence] ?? '#e6cf6f';
    const observed = contact.observedAt.slice(5, 16).replace('T', ' ');
    if (contact.accuracyKm) features.push({ type: 'Feature', geometry: { type: 'LineString',
      coordinates: continuousLine(geodesicCircle(contact.reportedPosition, contact.accuracyKm * 1000, 72)) },
      properties: { kind: 'area', color, selected: contact.id === selected } });
    features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: contact.reportedPosition }, properties: {
      kind: 'contact', intelId: contact.id, color, selected: contact.id === selected,
      label: label(map, 'Intel · ' + (contact.estimatedSize || contact.estimatedKind) + ' · ' + observed + ' · ' + contact.confidence, color) } });
  }
  if (draft && draft.length) {
    features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: continuousLine(draft) }, properties: { kind: 'draft', color: '#7fd1ff' } });
    for (const point of draft) features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: point }, properties: { kind: 'draft-point', color: '#7fd1ff' } });
  }
  const data: FeatureCollection = { type: 'FeatureCollection', features };
  const source = map.getSource<GeoJSONSource>(sourceId);
  if (source) source.setData(data);
  else map.addSource(sourceId, { type: 'geojson', data });
  if (map.getLayer(intelPointLayer)) return;
  map.addLayer({ id: 'intel:area', type: 'line', source: sourceId, filter: ['==', ['get', 'kind'], 'area'],
    paint: { 'line-color': ['get', 'color'], 'line-width': ['case', ['get', 'selected'], 2.5, 1.5], 'line-dasharray': [2, 2], 'line-opacity': 0.9 } });
  map.addLayer({ id: 'intel:draft', type: 'line', source: sourceId, filter: ['==', ['get', 'kind'], 'draft'],
    paint: { 'line-color': ['get', 'color'], 'line-width': 2, 'line-dasharray': [1, 1.5] } });
  map.addLayer({ id: 'intel:draft-points', type: 'circle', source: sourceId, filter: ['==', ['get', 'kind'], 'draft-point'],
    paint: { 'circle-color': ['get', 'color'], 'circle-radius': 4, 'circle-stroke-color': '#192735', 'circle-stroke-width': 1.5 } });
  map.addLayer({ id: intelPointLayer, type: 'circle', source: sourceId, filter: ['==', ['get', 'kind'], 'contact'],
    paint: { 'circle-color': 'rgba(0,0,0,0)', 'circle-radius': ['case', ['get', 'selected'], 10, 8], 'circle-stroke-color': ['get', 'color'],
      'circle-stroke-width': 2.5 } });
  map.addLayer({ id: 'intel:labels', type: 'symbol', source: sourceId, filter: ['==', ['get', 'kind'], 'contact'],
    layout: { 'icon-image': ['get', 'label'], 'icon-anchor': 'left', 'icon-offset': [14, 0], 'icon-allow-overlap': true } });
}

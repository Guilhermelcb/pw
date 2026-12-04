import type { GeoJSONSource, Map as GLMap } from 'maplibre-gl';
import type { Feature, FeatureCollection } from 'geojson';
import type { Scenario } from '../../../../packages/domain/model.js';
import { regionShapes } from '../../../../packages/domain/campaign/clocks.js';

/** Region boundaries in their display colors and markers for formations held at a boundary, derived from scenario state. */
export function drawCampaign(map: GLMap, s: Scenario, selected?: string) {
  const id = 'campaign-regions';
  const shapes = regionShapes(s).shapes;
  if (!map.getSource(id) && !shapes.length && !s.campaign.transfers.length) return;
  const features: Feature[] = shapes.flatMap((shape) => shape.rings.flatMap((polygon, i) => polygon.map((ring, j): Feature => ({
    type: 'Feature', id: shape.region.id + ':' + i + ':' + j, geometry: { type: 'LineString', coordinates: ring },
    properties: { color: shape.region.color ?? '#c9b27c', selected: shape.region.id === selected } }))));
  for (const transfer of s.campaign.transfers) features.push({ type: 'Feature', id: 'transfer:' + transfer.id,
    geometry: { type: 'Point', coordinates: transfer.position }, properties: { transfer: true } });
  const collection: FeatureCollection = { type: 'FeatureCollection', features };
  const source = map.getSource<GeoJSONSource>(id);
  if (source) source.setData(collection);
  else map.addSource(id, { type: 'geojson', data: collection });
  if (map.getLayer('campaign:boundary')) return;
  map.addLayer({ id: 'campaign:boundary', type: 'line', source: id, filter: ['==', ['geometry-type'], 'LineString'],
    paint: { 'line-color': ['get', 'color'], 'line-width': ['case', ['get', 'selected'], 4, 2.5], 'line-opacity': 0.85, 'line-dasharray': [3, 2] } });
  map.addLayer({ id: 'campaign:transfer', type: 'circle', source: id, filter: ['==', ['geometry-type'], 'Point'],
    paint: { 'circle-color': '#ffb65b', 'circle-stroke-color': '#192735', 'circle-stroke-width': 2, 'circle-radius': 8 } });
}

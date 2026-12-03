import type { ExpressionSpecification, GeoJSONSource, LayerSpecification, Map as GLMap } from 'maplibre-gl';
import { displayGeometry } from '../../../packages/domain/gis.js';
import { splitRasterBounds, type Feature, type Layer, type Scenario } from '../../../packages/domain/model.js';
import { layerPriority } from './layers.js';

type Rendered = { ids: string[]; layer: Layer; features: Feature[]; selection: string; rasterKey: string };
const renderedLayers = new WeakMap<GLMap, Map<string, Rendered>>();
const indexedFeatures = new WeakMap<Feature[], { byLayer: Map<string, Feature[]>; byId: Map<string, Feature> }>();
const paintNames = ['fill', 'line', 'circle'] as const;
const layerKey = (layer: Layer) => `edit:${encodeURIComponent(layer.id)}`;

function displayColor(layer: Layer, selection: string): ExpressionSpecification {
  const regular: ExpressionSpecification = ['coalesce', ['get', 'color'], layer.color];
  return selection ? ['case', ['==', ['get', 'fid'], selection], '#fff1c7', regular] : regular;
}

function vectorData(features: Feature[]): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: features.map((feature) => ({
      type: 'Feature', id: feature.id, geometry: displayGeometry(feature.geometry),
      properties: { fid: feature.id, color: feature.color ?? null },
    })),
  };
}

function vectorLayers(id: string, layer: Layer, selection: string): LayerSpecification[] {
  const color = displayColor(layer, selection);
  return [
    { id: `${id}:area`, source: id, type: 'fill', filter: ['==', ['geometry-type'], 'Polygon'],
      paint: { 'fill-color': color, 'fill-opacity': 0.22 * layer.opacity } },
    { id: `${id}:line`, source: id, type: 'line', filter: ['!=', ['geometry-type'], 'Point'],
      paint: { 'line-color': color, 'line-opacity': layer.opacity, 'line-width': 2,
        'line-dasharray': layer.kind === 'Sea lanes' ? [3, 2] : [1] } },
    { id: `${id}:point`, source: id, type: 'circle', filter: ['==', ['geometry-type'], 'Point'],
      paint: { 'circle-color': color, 'circle-radius': 5.5, 'circle-stroke-width': 2,
        'circle-stroke-color': '#243a43', 'circle-opacity': layer.opacity, 'circle-stroke-opacity': layer.opacity } },
  ];
}

function remove(map: GLMap, id: string, entry: Rendered) {
  for (const layerId of entry.ids) if (map.getLayer(layerId)) map.removeLayer(layerId);
  for (const sourceId of entry.layer.raster ? entry.ids : [id]) {
    if (map.getSource(sourceId)) map.removeSource(sourceId);
  }
}

function changedGeometry(previous: Feature[], current: Feature[]) {
  return previous.length !== current.length || previous.some((feature, index) => {
    const next = current[index];
    return feature !== next && (feature.id !== next.id || feature.color !== next.color || feature.geometry !== next.geometry);
  });
}

export function renderScenario(map: GLMap, scenario: Scenario, selected: string) {
  const previous = renderedLayers.get(map) ?? new Map<string, Rendered>();
  const entries = new Map<string, Rendered>();
  let index = indexedFeatures.get(scenario.features);
  if (!index) {
    index = { byLayer: new Map(), byId: new Map() };
    for (const feature of scenario.features) {
      let features = index.byLayer.get(feature.layerId);
      if (!features) index.byLayer.set(feature.layerId, features = []);
      features.push(feature);
      index.byId.set(feature.id, feature);
    }
    indexedFeatures.set(scenario.features, index);
  }
  const selectedLayer = index.byId.get(selected)?.layerId;
  const layers = [...scenario.layers].reverse().sort((a, b) => layerPriority(a) - layerPriority(b));
  const keep = new Set(layers.map(layerKey));
  for (const [id, entry] of previous) if (!keep.has(id)) remove(map, id, entry);

  for (const layer of layers) {
    const id = layerKey(layer);
    const features = index.byLayer.get(layer.id) ?? [];
    const selection = selectedLayer === layer.id ? selected : '';
    const raster = layer.raster;
    const sourceMin = raster?.sourceMinZoom ?? layer.minZoom;
    const sourceMax = raster?.sourceMaxZoom ?? layer.maxZoom;
    const rasterKey = raster ? JSON.stringify([raster.url, raster.bounds, sourceMin, sourceMax]) : '';
    let prior = previous.get(id);
    if (prior && (!map.getLayer(prior.ids[0]) || prior.rasterKey !== rasterKey)) {
      remove(map, id, prior);
      prior = undefined;
    }

    let ids: string[];
    if (!prior) {
      const limits = { minzoom: layer.minZoom, maxzoom: layer.maxZoom };
      const visibility = layer.visible ? 'visible' : 'none';
      if (raster) {
        ids = splitRasterBounds(raster.bounds).map((bounds, index) => {
          const sheet = `${id}:raster:${index}`;
          map.addSource(sheet, { type: 'raster', tiles: [raster.url], tileSize: 256, bounds, minzoom: sourceMin, maxzoom: sourceMax });
          map.addLayer({ id: sheet, type: 'raster', source: sheet, ...limits, layout: { visibility },
            paint: { 'raster-opacity': layer.opacity } });
          return sheet;
        });
      } else {
        map.addSource(id, { type: 'geojson', data: vectorData(features) });
        ids = vectorLayers(id, layer, selection).map((item) => {
          map.addLayer({ ...item, ...limits });
          if (!layer.visible) map.setLayoutProperty(item.id, 'visibility', 'none');
          return item.id;
        });
      }
    } else {
      ids = prior.ids;
      const old = prior.layer;
      if (old.visible !== layer.visible)
        for (const item of ids) map.setLayoutProperty(item, 'visibility', layer.visible ? 'visible' : 'none');
      if (old.minZoom !== layer.minZoom || old.maxZoom !== layer.maxZoom)
        for (const item of ids) map.setLayerZoomRange(item, layer.minZoom, layer.maxZoom);
      if (raster) {
        if (old.opacity !== layer.opacity) for (const item of ids) map.setPaintProperty(item, 'raster-opacity', layer.opacity);
      } else {
        if (changedGeometry(prior.features, features)) map.getSource<GeoJSONSource>(id)?.setData(vectorData(features));
        if (old.color !== layer.color || prior.selection !== selection)
          ids.forEach((item, index) => map.setPaintProperty(item, `${paintNames[index]}-color`, displayColor(layer, selection)));
        if (old.kind !== layer.kind) map.setPaintProperty(ids[1], 'line-dasharray', layer.kind === 'Sea lanes' ? [3, 2] : [1]);
        if (old.opacity !== layer.opacity) {
          map.setPaintProperty(ids[0], 'fill-opacity', 0.22 * layer.opacity);
          map.setPaintProperty(ids[1], 'line-opacity', layer.opacity);
          map.setPaintProperty(ids[2], 'circle-opacity', layer.opacity);
          map.setPaintProperty(ids[2], 'circle-stroke-opacity', layer.opacity);
        }
      }
    }
    entries.set(id, { ids, layer, features, selection, rasterKey });
  }

  const expected = [...entries.values()].flatMap((entry) => entry.ids);
  const order = map.getLayersOrder();
  const actual = order.filter((id) => id.startsWith('edit:'));
  const draft = order.find((id) => id === 'route:lines' || id.startsWith('military:') || id === 'draft-fill');
  const movedAboveDraft = draft && order.slice(order.indexOf(draft) + 1).some((id) => id.startsWith('edit:'));
  if (movedAboveDraft || expected.some((id, index) => id !== actual[index])) {
    for (const id of expected) map.moveLayer(id, draft);
  }
  renderedLayers.set(map, entries);
}

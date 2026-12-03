import type { LayerSpecification, Map as GLMap, StyleSpecification } from 'maplibre-gl';

export type BasemapMode = 'historical' | 'modern' | 'offline';
export type ReferencePreferences = {
  mode: BasemapMode;
  roads: boolean;
  railways: boolean;
  settlements: boolean;
  hillshade: boolean;
  intensity: number;
};

export const referenceKey = 'atlas.reference.v1';
export const libertyUrl = 'https://tiles.openfreemap.org/styles/liberty';
export const elevationUrl = 'https://tiles.mapterhorn.com/tilejson.json';
export const elevationId = 'reference:relief';
const physicalSources = new Set(['landcover', 'water', 'waterway', 'water_name', 'mountain_peak']);
const historicalLabels = new Set(['label_city', 'label_city_capital', 'label_town', 'label_village']);
const styleSource = (layer: LayerSpecification) => 'source-layer' in layer ? layer['source-layer'] : undefined;

export function referencePreferences(): ReferencePreferences {
  let raw: Partial<ReferencePreferences> | null = null;
  try { raw = JSON.parse(localStorage.getItem(referenceKey) ?? 'null'); } catch { /* optional preferences */ }
  const standalone = location.protocol === 'file:' || location.pathname.endsWith('/Pacific-Atlas.html');
  const mode = raw?.mode;
  return {
    mode: mode === 'modern' || mode === 'offline' || mode === 'historical' ? mode : standalone ? 'offline' : 'historical',
    roads: raw?.roads !== false,
    railways: raw?.railways !== false,
    settlements: raw?.settlements !== false,
    hillshade: raw?.hillshade === true,
    intensity: typeof raw?.intensity === 'number' && Number.isFinite(raw.intensity)
      ? Math.max(0, Math.min(1, raw.intensity)) : 0.35,
  };
}

export function campaignStyle(style: StyleSpecification): StyleSpecification {
  const layers = style.layers.filter((layer) => layer.type === 'background' ||
    physicalSources.has(styleSource(layer) ?? '') || historicalLabels.has(layer.id));
  return {
    version: 8,
    name: 'Pacific Atlas campaign geography',
    ...(style.glyphs ? { glyphs: style.glyphs } : {}),
    sources: { openmaptiles: style.sources.openmaptiles },
    layers: layers.map((layer) => {
      if (layer.type === 'background')
        return { ...layer, paint: { 'background-color': '#657870' } };
      if (layer.type === 'fill' && styleSource(layer) === 'water')
        return { ...layer, paint: { ...layer.paint, 'fill-color': '#385e70', 'fill-outline-color': '#64848a' } };
      if (layer.type === 'line' && styleSource(layer) === 'waterway')
        return { ...layer, paint: { ...layer.paint, 'line-color': '#6995a3' } };
      if (layer.type === 'fill' && styleSource(layer) === 'landcover')
        return { ...layer, paint: { ...layer.paint, 'fill-color': '#8b9b7e', 'fill-opacity': 0.3 } };
      if (layer.type === 'symbol') {
        const layout = { ...layer.layout };
        delete layout['icon-image'];
        return { ...layer, layout, paint: { ...layer.paint, 'text-color': '#f0e5ca', 'text-halo-color': '#30494f', 'text-halo-width': 1.2 } };
      }
      return layer;
    }),
  };
}

export async function fetchBasemap(mode: Exclude<BasemapMode, 'offline'>, signal: AbortSignal) {
  const response = await fetch(libertyUrl, { signal });
  if (!response.ok) throw Error('OpenFreeMap style request failed.');
  const style: StyleSpecification = await response.json();
  if (style.version !== 8 || !style.sources?.openmaptiles || !Array.isArray(style.layers))
    throw Error('OpenFreeMap returned an incompatible style.');
  // Reference styling leaves the editor camera and projection alone.
  delete style.center;
  delete style.zoom;
  delete style.bearing;
  delete style.pitch;
  delete style.terrain;
  return mode === 'historical' ? campaignStyle(style) : style;
}

export function applyReferenceVisibility(map: GLMap, mode: BasemapMode, prefs: ReferencePreferences, showLand: boolean) {
  if (mode === 'offline') {
    for (const id of ['shelf', 'coast', 'land', 'lakes'])
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', showLand ? 'visible' : 'none');
  }
  if (mode === 'modern') {
    for (const layer of map.getStyle().layers) {
      const source = styleSource(layer);
      const visible = source === 'place' ? prefs.settlements
        : source === 'transportation' || source === 'transportation_name'
          ? (layer.id.includes('rail') ? prefs.railways : prefs.roads) : undefined;
      if (visible !== undefined) map.setLayoutProperty(layer.id, 'visibility', visible ? 'visible' : 'none');
    }
  }

  if (prefs.hillshade) {
    if (!map.getSource(elevationId)) map.addSource(elevationId, {
      type: 'raster-dem', url: elevationUrl, encoding: 'terrarium', tileSize: 512,
    });
    if (!map.getLayer(elevationId)) {
      const before = map.getStyle().layers.find((layer) => layer.type === 'symbol' || layer.id.startsWith('edit:'));
      map.addLayer({
        id: elevationId, type: 'hillshade', source: elevationId,
        paint: { 'hillshade-exaggeration': prefs.intensity, 'hillshade-shadow-color': '#263932',
          'hillshade-highlight-color': '#d2c9a6', 'hillshade-accent-color': '#384b43' },
      }, before?.id);
    } else {
      map.setLayoutProperty(elevationId, 'visibility', 'visible');
      map.setPaintProperty(elevationId, 'hillshade-exaggeration', prefs.intensity);
    }
  } else if (map.getLayer(elevationId)) {
    map.setLayoutProperty(elevationId, 'visibility', 'none');
  }
}

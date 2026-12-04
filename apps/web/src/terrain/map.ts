import type { GeoJSONSource, Map as GLMap } from 'maplibre-gl';
import type { Feature as GeoFeature, FeatureCollection } from 'geojson';
import type { OverrideIndex } from '../../../../packages/domain/terrain/overrides.js';
import { sampleTerrain } from '../../../../packages/domain/terrain/sampling.js';
import type { DatasetManifest } from '../../../../packages/domain/terrain/schema.js';
import type { TerrainSource } from '../../../../packages/terrain-data/provider.js';

export const terrainModes = ['Off', 'Land cover', 'Slope', 'Wetness', 'Data completeness', 'Corrections applied', 'Dataset coverage'] as const;
export type TerrainMode = typeof terrainModes[number];
const classColors: Record<string, string> = {
  'open-ground': '#d9cf9a', grassland: '#b9d77d', scrub: '#a7b36a', agricultural: '#e8d36f', plantation: '#8fbf5a', forest: '#3f8f4a',
  'dense-forest': '#1f6237', wetland: '#5fb3a4', swamp: '#3e8b7c', mangrove: '#2e7a63', urban: '#d1555a', bare: '#c9b49a', sand: '#efe0b0',
  rocky: '#8f8a83', 'snow-ice': '#f4f8fb', 'inland-water': '#4a8fd6', 'coastal-water': '#5aa4e0', 'open-sea': '#2d5f9a', unknown: '#777777',
};

/** A sampled analytical grid over the view. Derived from scenario state and loaded datasets; never stored. */
export function terrainGrid(bounds: [number, number, number, number], mode: TerrainMode, sources: readonly TerrainSource[], overrides: OverrideIndex, at: string,
  columns = 48, rows = 32): GeoFeature[] {
  const [west, south, east, north] = bounds;
  const width = (east < west ? east + 360 : east) - west, height = north - south;
  const dx = width / columns, dy = height / rows;
  const features: GeoFeature[] = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < columns; c++) {
    const x = west + c * dx, y = south + r * dy;
    const sample = sampleTerrain([((x + dx / 2 + 540) % 360) - 180, y + dy / 2], { sources, overrides, at });
    let color: string | undefined, opacity = 0.45;
    if (mode === 'Land cover') color = classColors[sample.dominantLandCover ?? (sample.effective.surface === 'sea' ? 'open-sea' : 'unknown')];
    else if (mode === 'Slope') {
      const slope = sample.effective.slopeDegrees;
      color = slope === undefined ? '#777777' : slope < 3 ? '#9ed39b' : slope < 8 ? '#e7d27a' : slope < 15 ? '#e89a55' : '#c8483f';
    } else if (mode === 'Wetness') {
      const wet = sample.effective.wetness;
      color = wet === undefined ? '#777777' : wet < 0.25 ? '#e7dfc4' : wet < 0.5 ? '#9fd0c6' : wet < 0.75 ? '#4fa3b1' : '#1f5f8b';
    } else if (mode === 'Data completeness') {
      color = sample.completeness === 'complete' ? '#70d5bd' : sample.completeness === 'partial' ? '#fcdb86' : '#ff6b6b';
      opacity = sample.completeness === 'complete' ? 0.12 : 0.45;
    } else if (mode === 'Corrections applied') {
      if (!sample.appliedOverrides.length) continue;
      color = sample.conflicts.length ? '#ff6b6b' : '#c48df0';
    }
    if (!color) continue;
    features.push({ type: 'Feature', properties: { color, opacity },
      geometry: { type: 'Polygon', coordinates: [[[x, y], [x + dx, y], [x + dx, y + dy], [x, y + dy], [x, y]]] } });
  }
  return features;
}

export function terrainCoverage(manifests: readonly DatasetManifest[]) {
  return manifests.flatMap((manifest): GeoFeature[] => {
    const [west, south, east, north] = manifest.bounds;
    const parts = west > east ? [[west, 180], [-180, east]] : [[west, east]];
    return parts.map(([w, e], part) => ({
      type: 'Feature', id: manifest.id + '-' + part, properties: { name: manifest.name,
        color: manifest.enabled === false ? '#a7a9b2' : manifest.kind === 'vector' ? '#66d4c2' : '#9587e9',
        opacity: manifest.enabled === false ? 0.14 : 0.35 },
      geometry: { type: 'Polygon', coordinates: [[[w, south], [e, south], [e, north], [w, north], [w, south]]] },
    }));
  });
}

export function drawTerrainGrid(map: GLMap, features: GeoFeature[]) {
  const id = 'terrain-analysis', collection: FeatureCollection = { type: 'FeatureCollection', features };
  const source = map.getSource<GeoJSONSource>(id);
  if (source) source.setData(collection);
  else if (features.length) map.addSource(id, { type: 'geojson', data: collection });
  else return;
  if (map.getLayer('terrain:analysis')) return;
  const before = map.getStyle().layers.find((layer) => layer.id.startsWith('edit:') || layer.id.startsWith('route:') || layer.id.startsWith('military:'))?.id;
  map.addLayer({ id: 'terrain:analysis', type: 'fill', source: id,
    paint: { 'fill-color': ['get', 'color'], 'fill-opacity': ['get', 'opacity'], 'fill-antialias': false } }, before);
}

import React from 'react';
import type { Layer, Scenario } from '../../../packages/domain/model.js';
import { Icon } from './icons.js';

type LayerGroup = 'Historical maps' | 'Territorial control' | 'Infrastructure' | 'Resources' | 'Game regions' | 'Installations' | 'Other geography';
const drawingOrder: LayerGroup[] = ['Historical maps', 'Other geography', 'Territorial control', 'Infrastructure', 'Resources', 'Game regions', 'Installations'];
export const layerPriority = (layer: Layer) => drawingOrder.indexOf(layerGroup(layer));
export function layerGroup(layer: Layer): LayerGroup {
  switch (layer.kind) {
    case 'Historical raster': return 'Historical maps';
    case 'Territories': case 'Occupation': case 'Contested areas': return 'Territorial control';
    case 'Roads': case 'Railways': case 'Rivers': case 'Sea lanes': return 'Infrastructure';
    case 'Resources': return 'Resources';
    case 'Regions': return 'Game regions';
    case 'Installations': return 'Installations';
    default: return 'Other geography';
  }
}

export function LayerGroups({ layers, counts, selected, select, toggle }: {
  layers: Scenario['layers'];
  counts: Map<string, number>;
  selected?: string;
  select: (id: string) => void;
  toggle: (layer: Layer) => void;
}) {
  const groups = new Map<LayerGroup, Layer[]>();
  for (const layer of layers) {
    const group = layerGroup(layer);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(layer);
  }
  return <>{[...groups].sort(([a], [b]) => drawingOrder.indexOf(b) - drawingOrder.indexOf(a)).map(([group, children]) => (
    <details className="layer-group" key={group} open>
      <summary>{group}</summary>
      {children.map((layer) => (
        <div key={layer.id} className={'layer ' + (layer.id === selected ? 'chosen' : '')}>
          <button className="layerName" onClick={() => select(layer.id)}>
            <i style={{ background: layer.color }} /> {layer.name}
            {layer.raster ? <small title="Read-only raster">XYZ</small> : <small>{counts.get(layer.id) ?? 0}</small>}
          </button>
          <button className="iconbtn" aria-label={(layer.visible ? 'Hide ' : 'Show ') + layer.name}
            title={(layer.visible ? 'Hide ' : 'Show ') + layer.name} onClick={() => toggle(layer)}>
            <Icon name={layer.visible ? 'eye' : 'off'} />
          </button>
        </div>
      ))}
    </details>
  ))}</>;
}

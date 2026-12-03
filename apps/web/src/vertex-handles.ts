import { useEffect } from 'react';
import maplibregl, { type Map as GLMap, type Marker } from 'maplibre-gl';
import { paths, wrap } from '../../../packages/domain/gis.js';
import type { Feature, Position } from '../../../packages/domain/model.js';
import { editFeature } from './store.js';

export const vertexHandleLimit = 500;
export function useVertexHandles(map: GLMap | null, feature: Feature | undefined, enabled: boolean,
  warning: (message: string) => void, error: (message: string) => void) {
  useEffect(() => {
    if (!map || !feature || !enabled) return;
    const markers: Marker[] = [];
    const polygon = feature.geometry.type.includes('Polygon');
    const add = (element: HTMLElement, coords: Position, draggable = false) => {
      const marker = new maplibregl.Marker({ element, draggable }).setLngLat([coords[0], coords[1]]).addTo(map);
      markers.push(marker);
      return marker;
    };
    const update = (path: number, index: number, operation: 'move' | 'insert' | 'remove', point?: Position) => {
      try {
        const next = structuredClone(feature.geometry);
        if (next.type === 'Point') {
          if (point) next.coordinates = point;
        } else {
          const ring = paths(next)[path];
          if (operation === 'remove') ring.splice(index, 1);
          if (operation === 'insert' && point) ring.splice(index, 0, point);
          if (operation === 'move' && point) ring[index] = point;
          if (polygon && ring.length) ring[ring.length - 1] = [...ring[0]];
        }
        warning(editFeature(feature.id, { geometry: next }) ?? '');
        error('');
      } catch (failure) {
        error(failure instanceof Error ? failure.message : String(failure));
      }
    };
    paths(feature.geometry).forEach((ring, path) => {
      const count = polygon ? ring.length - 1 : ring.length;
      ring.slice(0, count).forEach((point, index) => {
        const vertex = document.createElement('button');
        vertex.className = 'vertex';
        vertex.title = 'Drag vertex; right-click to remove';
        vertex.setAttribute('aria-label', 'Vertex ' + (index + 1));
        const marker = add(vertex, point, true);
        marker.on('dragend', () => {
          const end = marker.getLngLat();
          update(path, index, 'move', [wrap(end.lng), end.lat, ...point.slice(2)]);
          marker.setLngLat([point[0], point[1]]);
        });
        vertex.oncontextmenu = (event) => {
          event.preventDefault();
          if (feature.geometry.type !== 'Point') update(path, index, 'remove');
        };
        const next = ring[index + 1];
        if (!next) return;
        const middle: Position = [wrap(point[0] + wrap(next[0] - point[0]) / 2), (point[1] + next[1]) / 2];
        const midpoint = document.createElement('button');
        midpoint.className = 'midpoint';
        midpoint.title = 'Insert vertex';
        midpoint.setAttribute('aria-label', 'Insert vertex after vertex ' + (index + 1));
        midpoint.onclick = (event) => {
          event.stopPropagation();
          update(path, index + 1, 'insert', middle);
        };
        add(midpoint, middle);
      });
    });
    return () => markers.forEach((marker) => marker.remove());
  }, [map, feature, enabled, warning, error]);
}

import type { GeoJSONSource, Map as GLMap } from 'maplibre-gl';
import { longitude, physicalParent, resolvePoses } from '../../../../packages/domain/military/positions.js';
import { organizationIndex } from '../../../../packages/domain/military/organization.js';
import { representation, type Marker, type RepresentationOptions } from '../../../../packages/domain/military/representation.js';
import { isEntity, type MilitaryRecord } from '../../../../packages/domain/military/schema.js';
import { spreadMarkers } from './declutter.js';

const sourceId = 'military:points';
const selectionId = 'military:selected';
const leadersId = 'military:leaders';
export const militaryGroups = ['installations', 'formations', 'units'] as const;
export const groupLabel = { installations: 'Military installations', formations: 'Military formations', units: 'Individual military units' };
export type MilitaryMapPrefs = Record<typeof militaryGroups[number], boolean> & { labels: boolean; attached: boolean; indicators: boolean };
export const defaultMilitaryMapPrefs: MilitaryMapPrefs = { installations: true, formations: true, units: true, labels: false, attached: false, indicators: true };
const group = (item: MilitaryRecord) => item.kind === 'installation' ? 'installations' : ['command', 'ground', 'naval'].includes(item.kind) ? 'formations' : 'units';
const symbol = (item: MilitaryRecord, detailed: boolean) => {
  if (item.kind === 'command') return 'HQ';
  if (detailed && (item.kind === 'naval' || item.kind === 'ship')) return '▲';
  if (item.kind === 'ground') {
    const classification = [item.classification, item.role, item.mechanization].filter(Boolean).join(' ').toLowerCase();
    return /armou?r/.test(classification) ? '◉' : /artillery/.test(classification) ? '●' : /mechaniz/.test(classification) ? 'M' : '×';
  }
  if (item.kind === 'ship') return item.classification?.slice(0, 2).toUpperCase() || '◆';
  if (item.kind === 'naval') return '≈';
  if (item.kind === 'air') return '↟';
  if (item.kind !== 'installation') return '•';
  const facility = item.capabilities[0]?.category.toLowerCase() ?? '';
  if (facility.includes('air')) return 'AF';
  if (facility.includes('port') || facility.includes('naval')) return 'NB';
  if (facility.includes('yard')) return 'SY';
  if (facility.includes('radar')) return 'RD';
  if (facility.includes('fort')) return 'FT';
  if (facility.includes('headquarters')) return 'HQ';
  return 'IN';
};

interface Frame {
  records: MilitaryRecord[];
  selected: string;
  prefs: MilitaryMapPrefs;
  options: RepresentationOptions;
  markers: Map<string, Marker>;
  fingerprint: string;
  source: GeoJSONSource;
  images: Set<string>;
  selectedImages: Set<string>;
  viewKey: string;
  anchors: Map<string, [number, number]>;
}
const cache = new WeakMap<GLMap, Frame>();
const empty = (): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features: [] });

function sprite(map: GLMap, id: string, mark: string, color: string, selected: boolean, limited: boolean, shortLabel: string, category: string) {
  if (map.hasImage(id)) return;
  const canvas = document.createElement('canvas');
  canvas.width = 36 * 2;
  canvas.height = 30 * 2;
  const context = canvas.getContext('2d')!;
  context.scale(2, 2);
  context.fillStyle = '#17262d';
  context.strokeStyle = selected ? '#fff1c7' : color;
  context.lineWidth = selected ? 3 : 1.5;
  context.beginPath();
  if (category === 'units') {
    context.moveTo(4, 18); context.lineTo(18, 6); context.lineTo(32, 18); context.lineTo(18, 29); context.closePath();
  } else if (category === 'installations') {
    context.rect(6, 7, 24, 21);
  } else {
    context.rect(3, 9, 30, 18); context.moveTo(18, 5); context.lineTo(18, 9);
  }
  context.fill(); context.stroke();
  context.fillStyle = color;
  context.textAlign = 'center';
  context.font = 'bold 12px sans-serif';
  context.fillText(mark, 18, 22);
  if (shortLabel) {
    context.font = 'bold 7px sans-serif';
    context.fillText(shortLabel, 18, 7, 24);
  }
  if (limited) { context.fillStyle = '#ffc176'; context.fillRect(29, 6, 4, 4); }
  map.addImage(id, context.getImageData(0, 0, canvas.width, canvas.height), { pixelRatio: 2 });
}

function labelImage(map: GLMap, id: string, label: string) {
  if (map.hasImage(id)) return;
  const canvas = document.createElement('canvas');
  canvas.width = 220;
  canvas.height = 34;
  const context = canvas.getContext('2d')!;
  context.scale(2, 2);
  context.font = '600 10px sans-serif';
  context.textAlign = 'center';
  context.lineWidth = 3;
  context.strokeStyle = '#17262d';
  context.strokeText(label, 55, 12, 106);
  context.fillStyle = '#f5edda';
  context.fillText(label, 55, 12, 106);
  map.addImage(id, context.getImageData(0, 0, canvas.width, canvas.height), { pixelRatio: 2 });
}

export function renderMilitary(map: GLMap, records: MilitaryRecord[], selected: string, prefs: MilitaryMapPrefs, options: RepresentationOptions) {
  const previous = cache.get(map);
  const center = map.getCenter(), canvas = map.getCanvas();
  const viewKey = JSON.stringify([map.getZoom(), map.getBearing(), map.getPitch(), center.lng, center.lat, canvas.clientWidth, canvas.clientHeight]);
  let source = map.getSource<GeoJSONSource>(sourceId);
  const samePlan = !!source && previous?.source === source && previous.records === records && previous.prefs === prefs && previous.options === options && previous.viewKey === viewKey;
  if (samePlan && previous.selected === selected) return;
  if (!source && !records.some(isEntity)) return;
  if (!source) {
    map.addSource(sourceId, { type: 'geojson', data: empty() });
    source = map.getSource<GeoJSONSource>(sourceId)!;
    const draft = map.getLayer('draft-fill') ? 'draft-fill' : undefined;
    map.addSource(leadersId, { type: 'geojson', data: empty() });
    map.addLayer({ id: leadersId, type: 'line', source: leadersId, minzoom: 1,
      paint: { 'line-color': '#b4c4be', 'line-opacity': 0.5, 'line-width': 1, 'line-dasharray': [2, 2] } }, draft);
    for (const category of militaryGroups) {
      map.addLayer({ id: 'military:' + category, type: 'symbol', source: sourceId, minzoom: 1,
        filter: ['==', ['get', 'group'], category],
        layout: { 'icon-image': ['get', 'icon'], 'icon-allow-overlap': true, 'icon-rotate': ['get', 'heading'], 'icon-rotation-alignment': 'map' } }, draft);
    }
    map.addLayer({ id: 'military:labels', type: 'symbol', source: sourceId, minzoom: 4,
      filter: ['has', 'label'], layout: { 'icon-image': ['get', 'label'], 'icon-offset': [0, 24], 'icon-optional': true } }, draft);
    map.addSource(selectionId, { type: 'geojson', data: empty() });
    map.addLayer({ id: selectionId, type: 'symbol', source: selectionId, layout: {
      'icon-image': ['get', 'icon'], 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-rotate': ['get', 'heading'],
      'icon-rotation-alignment': 'map',
    } }, draft);
  }
  let markers = samePlan ? previous.markers : representation(records, { ...options, detail: prefs.attached }).markers;
  const anchors = samePlan ? previous.anchors : new Map<string, [number, number]>();
  if (!samePlan) {
    const visible = [...markers.values()].filter((marker) => prefs[group(marker.record)]);
    const screen = visible.map((marker) => {
      const anchor: [number, number] = [center.lng + longitude(marker.coordinates[0] - center.lng), marker.coordinates[1]];
      anchors.set(marker.id, anchor);
      const point = map.project(anchor);
      return { id: marker.id, x: point.x, y: point.y,
        parentId: physicalParent(marker.record) ?? ('parentId' in marker.record ? marker.record.parentId : undefined) };
    });
    // Cap displacement: at world scale there is not enough screen space for every unit.
    const maxRings = map.getZoom() < 5 ? 1 : 3;
    const placed = spreadMarkers(screen, prefs.labels || prefs.indicators ? 124 : 52, prefs.labels || prefs.indicators ? 72 : 52, maxRings);
    const originalById = new Map(screen.map((point) => [point.id, point]));
    const kept = visible.filter((marker) => placed.has(marker.id));
    markers = new Map(kept.map((marker) => {
      const point = placed.get(marker.id), original = originalById.get(marker.id);
      if (!point || !original || (point.x === original.x && point.y === original.y))
        return [marker.id, { ...marker, coordinates: anchors.get(marker.id)! }];
      const location = map.unproject([point.x, point.y]);
      return [marker.id, { ...marker, coordinates: [location.lng, location.lat] as [number, number] }];
    }));
    for (const marker of visible) if (!placed.has(marker.id) && markers.size) {
      const point = originalById.get(marker.id)!;
      let nearest: Marker | undefined, distance = Infinity;
      for (const candidate of kept) {
        const anchor = originalById.get(candidate.id)!;
        const d = Math.hypot(anchor.x - point.x, anchor.y - point.y);
        if (d < distance) { distance = d; nearest = markers.get(candidate.id); }
      }
      if (nearest) nearest.represented += 1 + marker.represented;
    }
  }
  const byId = organizationIndex(records).byId;
  const detailed = options.zoom >= 10;
  function feature(marker: Marker, active: boolean, images: Set<string>, labelCount: number): GeoJSON.Feature {
    const item = marker.record, category = group(item);
    const faction = 'factionId' in item ? byId.get(item.factionId ?? '') : undefined;
    const color = faction?.kind === 'faction' ? faction.color : '#b4c4be';
    const limited = isEntity(item) && item.status !== 'Available';
    const short = ('echelon' in item ? item.echelon : undefined)?.slice(0, 3).toUpperCase() ??
      (isEntity(item) && item.position.mode !== 'independent' ? '·' : '');
    const mark = symbol(item, detailed);
    const icon = 'mil-icon:' + JSON.stringify([category, mark, color, active, limited, short]);
    images.add(icon);
    sprite(map, icon, mark, color, active, limited, short, category);
    const anchor = anchors.get(item.id);
    const properties: Record<string, string | number> = { militaryId: item.id, group: category, icon,
      heading: detailed && (item.kind === 'naval' || item.kind === 'ship') ? marker.heading : 0, represented: marker.represented };
    if (anchor) { properties.anchorLongitude = anchor[0]; properties.anchorLatitude = anchor[1]; }
    if (!active && labelCount < 250) {
      const text = [prefs.labels ? (item.shortName || ('designation' in item ? item.designation : undefined) || item.name).slice(0, 24) : '',
        prefs.indicators && marker.represented ? '+' + marker.represented : '', prefs.indicators && marker.dispersed ? 'Dispersed' : '']
        .filter(Boolean).join(' · ');
      if (text) {
        const image = 'mil-label:' + text;
        images.add(image);
        labelImage(map, image, text);
        properties.label = image;
      }
    }
    return { type: 'Feature', id: item.id, geometry: { type: 'Point', coordinates: marker.coordinates }, properties };
  }
  let images = previous?.images ?? new Set<string>();
  let fingerprint = previous?.fingerprint ?? '';
  if (!samePlan) {
    images = new Set();
    const data = empty();
    let labels = 0;
    for (const marker of markers.values()) if (prefs[group(marker.record)]) {
      const featureData = feature(marker, false, images, labels);
      data.features.push(featureData);
      if (featureData.properties?.label) labels++;
    }
    fingerprint = JSON.stringify(data.features);
    if (fingerprint !== previous?.fingerprint || source !== previous.source) source.setData(data);
    const leaders = empty();
    for (const marker of markers.values()) {
      const anchor = anchors.get(marker.id);
      const displayed = map.project(marker.coordinates), actual = anchor && map.project(anchor);
      if (anchor && actual && Math.hypot(displayed.x - actual.x, displayed.y - actual.y) > 1) leaders.features.push({
        type: 'Feature', geometry: { type: 'LineString', coordinates: [anchor, marker.coordinates] }, properties: {},
      });
    }
    map.getSource<GeoJSONSource>(leadersId)?.setData(leaders);
  }
  const selectedRecord = byId.get(selected), pose = selectedRecord && resolvePoses(records).get(selected);
  let choice = markers.get(selected) ?? (pose && selectedRecord ? { ...pose, id: selected, record: selectedRecord,
    represented: 0, dispersed: false, derived: false } : undefined);
  if (choice && !markers.has(selected)) {
    const actual = map.project([center.lng + longitude(choice.coordinates[0] - center.lng), choice.coordinates[1]]);
    const points = [...markers.values()].map((marker) => {
      const point = map.project(marker.coordinates);
      return { id: '0:' + marker.id, x: point.x, y: point.y };
    });
    const point = spreadMarkers([...points, { id: '1:selected', x: actual.x, y: actual.y }],
      prefs.labels || prefs.indicators ? 124 : 52, prefs.labels || prefs.indicators ? 72 : 52, map.getZoom() < 5 ? 1 : 3).get('1:selected');
    if (point) {
      const location = map.unproject([point.x, point.y]);
      choice = { ...choice, coordinates: [location.lng, location.lat] };
    }
  }
  const highlight = empty(), selectedImages = new Set<string>();
  if (choice) highlight.features.push(feature(choice, true, selectedImages, 0));
  map.getSource<GeoJSONSource>(selectionId)?.setData(highlight);
  for (const image of [...(previous?.images ?? []), ...(previous?.selectedImages ?? [])]) {
    if (!images.has(image) && !selectedImages.has(image) && map.hasImage(image)) map.removeImage(image);
  }
  cache.set(map, { records, selected, prefs, options, markers, fingerprint, images, selectedImages, source, viewKey, anchors });
}

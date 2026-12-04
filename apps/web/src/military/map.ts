import type { GeoJSONSource, Map as GLMap } from 'maplibre-gl';
import { resolvePoses } from '../../../../packages/domain/military/positions.js';
import { organizationIndex } from '../../../../packages/domain/military/organization.js';
import { representation, type Marker, type RepresentationOptions } from '../../../../packages/domain/military/representation.js';
import { isEntity, type MilitaryRecord } from '../../../../packages/domain/military/schema.js';
import { counterPositionKey } from './hit-cycle.js';

const sourceId = 'military:points';
const selectionId = 'military:selected';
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
  stacks: Map<string, string[]>;
  fingerprint: string;
  source: GeoJSONSource;
  images: Set<string>;
  selectedImages: Set<string>;
  viewKey: string;
}
const cache = new WeakMap<GLMap, Frame>();
const empty = (): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features: [] });

function counterOutline(context: CanvasRenderingContext2D, category: string) {
  context.beginPath();
  if (category === 'units') {
    context.moveTo(4, 18); context.lineTo(18, 6); context.lineTo(32, 18); context.lineTo(18, 29); context.closePath();
  } else if (category === 'installations') {
    context.rect(6, 7, 24, 21);
  } else {
    context.rect(3, 9, 30, 18);
  }
}

function sprite(map: GLMap, id: string, mark: string, color: string, selected: boolean, limited: boolean, shortLabel: string, category: string, stack: number) {
  const backingCounters = Math.min(stack - 1, 4);
  if (map.hasImage(id)) return;
  const canvas = document.createElement('canvas');
  // Pad both sides so the front counter has the same anchor as a single counter.
  const horizontalPadding = backingCounters * 2;
  const verticalPadding = backingCounters * 4 + (backingCounters ? 1 : 0);
  canvas.width = (36 + horizontalPadding * 2) * 2;
  canvas.height = (30 + verticalPadding * 2) * 2;
  const context = canvas.getContext('2d')!;
  context.scale(2, 2);
  context.translate(horizontalPadding, verticalPadding);
  for (let layer = backingCounters; layer > 0; layer--) {
    context.save();
    context.translate(layer * 2, layer * 4);
    counterOutline(context, category);
    context.fillStyle = '#263940';
    context.strokeStyle = color;
    context.lineWidth = 1.25;
    context.fill();
    context.stroke();
    context.restore();
  }
  context.fillStyle = '#17262d';
  context.strokeStyle = selected ? '#fff1c7' : color;
  context.lineWidth = selected ? 3 : 1.5;
  counterOutline(context, category);
  context.fill(); context.stroke();
  if (category === 'formations') {
    context.beginPath();
    context.moveTo(18, 5); context.lineTo(18, 9);
    context.stroke();
  }
  context.fillStyle = color;
  context.textAlign = 'center';
  context.font = 'bold 12px sans-serif';
  context.fillText(mark, 18, 22);
  if (shortLabel) {
    context.font = 'bold 7px sans-serif';
    context.fillText(shortLabel, 18, 7, 24);
  }
  if (limited) { context.fillStyle = '#ffc176'; context.fillRect(29, 6, 4, 4); }
  if (stack > 1) {
    const label = String(stack);
    context.font = 'bold 9px sans-serif';
    const width = context.measureText(label).width + 7;
    context.fillStyle = '#f5edda';
    context.beginPath();
    context.roundRect(35 - width, 0, width, 11, 3);
    context.fill();
    context.fillStyle = '#17262d';
    context.fillText(label, 35 - width / 2, 8.5);
  }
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
  const markers = samePlan ? previous.markers : representation(records, { ...options, detail: prefs.attached }).markers;
  const stacks = samePlan ? previous.stacks : new Map<string, string[]>();
  if (!samePlan) for (const marker of markers.values()) if (prefs[group(marker.record)]) {
    const key = counterPositionKey(marker.coordinates);
    const stack = stacks.get(key);
    if (stack) stack.push(marker.id);
    else stacks.set(key, [marker.id]);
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
    const stack = stacks.get(counterPositionKey(marker.coordinates))?.length ?? 1;
    const icon = 'mil-icon:' + JSON.stringify([category, mark, color, active, limited, short, stack]);
    images.add(icon);
    sprite(map, icon, mark, color, active, limited, short, category, stack);
    const properties: Record<string, string | number> = { militaryId: item.id, group: category, icon,
      stackCount: stack, heading: detailed && (item.kind === 'naval' || item.kind === 'ship') ? marker.heading : 0, represented: marker.represented };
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

  }
  const selectedRecord = byId.get(selected), pose = selectedRecord && resolvePoses(records).get(selected);
  const choice = markers.get(selected) ?? (pose && selectedRecord ? { ...pose, id: selected, record: selectedRecord,
    represented: 0, dispersed: false, derived: false } : undefined);
  const highlight = empty(), selectedImages = new Set<string>();
  if (choice) highlight.features.push(feature(choice, true, selectedImages, 0));
  map.getSource<GeoJSONSource>(selectionId)?.setData(highlight);
  for (const image of [...(previous?.images ?? []), ...(previous?.selectedImages ?? [])]) {
    if (!images.has(image) && !selectedImages.has(image) && map.hasImage(image)) map.removeImage(image);
  }
  cache.set(map, { records, selected, prefs, options, markers, stacks, fingerprint, images, selectedImages, source, viewKey });
}


/** Include every displayed member of each hit stack, even when its front counter obscures the rest. */
export function militaryStackHits(map: GLMap, hits: string[]) {
  const frame = cache.get(map);
  return [...new Set(hits.flatMap((id) => {
    const marker = frame?.markers.get(id);
    return (marker && frame?.stacks.get(counterPositionKey(marker.coordinates))) ?? [id];
  }))];
}

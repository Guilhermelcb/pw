import type { GeoJSONSource, Map as GLMap } from 'maplibre-gl';
import { resolvePositions } from '../../../../packages/domain/military/operations.js';
import { isEntity, type MilitaryEntity, type MilitaryRecord } from '../../../../packages/domain/military/schema.js';

const sourceId = 'military:points';
export const militaryGroups = ['installations', 'formations', 'units'] as const;
export const groupLabel = { installations: 'Military installations', formations: 'Military formations', units: 'Individual military units' };
export type MilitaryMapPrefs = Record<typeof militaryGroups[number], boolean> & { labels: boolean; attached: boolean };
export const defaultMilitaryMapPrefs: MilitaryMapPrefs = { installations: true, formations: true, units: true, labels: false, attached: false };
const group = (item: MilitaryEntity) => item.kind === 'installation' ? 'installations' : item.kind === 'ground' || item.kind === 'naval' ? 'formations' : 'units';
const symbol = (item: MilitaryEntity) => {
  if (item.kind !== 'installation') return { ground: '×', naval: '≈', ship: '◆', air: '↟' }[item.kind];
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
  images: Set<string>;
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

export function renderMilitary(map: GLMap, records: MilitaryRecord[], selected: string, prefs: MilitaryMapPrefs) {
  const previous = cache.get(map);
  let source = map.getSource<GeoJSONSource>(sourceId);
  if (source && previous?.records === records && previous.selected === selected && previous.prefs === prefs) return;
  const entities = records.filter(isEntity);
  const positions = resolvePositions(records);
  const colors = new Map(records.flatMap((item) => item.kind === 'faction' ? [[item.id, item.color] as const] : []));
  if (!source && !entities.length) return;
  if (!source) {
    map.addSource(sourceId, { type: 'geojson', data: empty() });
    source = map.getSource<GeoJSONSource>(sourceId)!;
    const draft = map.getLayer('draft-fill') ? 'draft-fill' : undefined;
    for (const category of militaryGroups) {
      map.addLayer({ id: 'military:' + category, type: 'symbol', source: sourceId, minzoom: 1,
        filter: ['==', ['get', 'group'], category],
        layout: { 'icon-image': ['get', 'icon'], 'icon-allow-overlap': true, 'symbol-sort-key': ['get', 'priority'] } }, draft);
    }
    map.addLayer({ id: 'military:labels', type: 'symbol', source: sourceId, minzoom: 6,
      filter: ['has', 'label'], layout: { 'icon-image': ['get', 'label'], 'icon-offset': [0, 24], 'icon-optional': true } }, draft);
  }
  const images = new Set<string>();
  const data = empty();
  let labels = 0;
  for (const item of entities) {
    const category = group(item), active = selected === item.id;
    if (!prefs[category] || (item.position.mode !== 'independent' && !prefs.attached && !active)) continue;
    const coords = positions.get(item.id);
    if (!coords) continue;
    const color = colors.get(item.factionId ?? '') ?? '#b4c4be';
    const limited = item.status !== 'Available';
    const short = ('echelon' in item ? item.echelon : undefined)?.slice(0, 3).toUpperCase() ?? '';
    const mark = symbol(item);
    const icon = 'mil-icon:' + JSON.stringify([category, mark, color, active, limited, short]);
    images.add(icon);
    sprite(map, icon, mark, color, active, limited, short, category);
    const properties: Record<string, string | number> = { militaryId: item.id, group: category, icon, priority: active ? 1 : 0 };
    if (prefs.labels && (labels++ < 250 || active)) {
      const text = (item.shortName || item.designation || item.name).slice(0, 24);
      const image = 'mil-label:' + text;
      images.add(image);
      labelImage(map, image, text);
      properties.label = image;
    }
    data.features.push({ type: 'Feature', id: item.id, geometry: { type: 'Point', coordinates: coords }, properties });
  }
  source.setData(data);
  for (const image of previous?.images ?? []) if (!images.has(image) && map.hasImage(image)) map.removeImage(image);
  cache.set(map, { records, selected, prefs, images });
}

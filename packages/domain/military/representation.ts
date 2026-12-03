import { organizationIndex, descendants, parentIn, type Perspective } from './organization.js';
import { geographicOffset, physicalParent, resolvePoses, type Location } from './positions.js';
import { isEntity, type Military, type MilitaryRecord } from './schema.js';

export type ZoomProfile = NonNullable<NonNullable<Military['settings']>['zoom']>;
export type Expansion = 'one' | 'all' | 'collapse';
export type RepresentationOptions = { zoom: number; profile?: ZoomProfile; overrides?: ReadonlyMap<string, Expansion>; isolate?: string; detail?: boolean };
export const defaultZoomProfile: ZoomProfile = { perspective: 'Physical', dispersionKm: 175, thresholds: {} };
const kindThresholds: Record<string, number> = { command: 2, naval: 5, ground: 6, installation: 6, ship: 10, air: 10 };
const levelThresholds: Record<string, number> = {
  theater: 2, 'army group': 3, army: 4, corps: 5, fleet: 4, 'task force': 5, division: 6, 'task group': 7,
  brigade: 8, regiment: 8, squadron: 9, battalion: 10, company: 11,
};
const domains: Record<string, string> = { ground: 'ground', naval: 'naval', ship: 'naval', air: 'air', installation: 'installation', command: 'command' };
const displayLevel = (record: MilitaryRecord) => 'echelon' in record ? record.echelon ?? ('classification' in record ? record.classification : undefined)
  : 'classification' in record ? record.classification : undefined;

export function zoomThreshold(record: MilitaryRecord, profile: ZoomProfile) {
  const level = (displayLevel(record) ?? '').trim().toLowerCase();
  const threshold = (key: string) => Object.hasOwn(profile.thresholds, key) ? profile.thresholds[key] : undefined;
  return (isEntity(record) ? record.minZoom : undefined) ??
    threshold('level:' + level) ?? threshold('kind:' + record.kind) ?? threshold('domain:' + domains[record.kind]) ??
    (Object.hasOwn(levelThresholds, level) ? levelThresholds[level] : kindThresholds[record.kind] ?? 6);
}

export type Marker = { id: string; record: MilitaryRecord; coordinates: Location; heading: number; represented: number; dispersed: boolean; derived: boolean };
const radians = Math.PI / 180;
type Vector = [number, number, number];
function vector([lon, lat]: Location): Vector {
  const phi = lat * radians, lambda = lon * radians;
  return [Math.cos(phi) * Math.cos(lambda), Math.cos(phi) * Math.sin(lambda), Math.sin(phi)];
}
function add(a: Vector | undefined, b: Vector): Vector {
  return a ? [a[0] + b[0], a[1] + b[1], a[2] + b[2]] : b;
}
const anchorCache = new WeakMap<MilitaryRecord[], Map<Perspective, Map<string, Location>>>();
function commandAnchors(records: MilitaryRecord[], perspective: Perspective) {
  let cached = anchorCache.get(records);
  if (!cached) anchorCache.set(records, cached = new Map());
  const prior = cached.get(perspective);
  if (prior) return prior;
  const anchors = new Map<string, Location>();
  cached.set(perspective, anchors);
  if (perspective === 'Physical' || perspective === 'Hosted') return anchors;
  const index = organizationIndex(records), poses = resolvePoses(records);
  const counts = new Map<string, number>(), sums = new Map<string, Vector>();
  for (const record of records) {
    const count = index.children(perspective).get(record.id)?.length ?? 0;
    if (count) counts.set(record.id, count);
    const pose = poses.get(record.id);
    if (pose) sums.set(record.id, vector(pose.coordinates));
  }
  const queue = records.filter((record) => !counts.has(record.id));
  while (queue.length) {
    const record = queue.pop()!, sum = sums.get(record.id);
    if (record.kind === 'command' && sum && Math.hypot(...sum) > 1e-7) anchors.set(record.id,
      [Math.atan2(sum[1], sum[0]) / radians, Math.atan2(sum[2], Math.hypot(sum[0], sum[1])) / radians]);
    const parent = parentIn(record, perspective);
    if (!parent) continue;
    if (sum) sums.set(parent, add(sums.get(parent), sum));
    const left = (counts.get(parent) ?? 0) - 1;
    counts.set(parent, left);
    const ancestor = index.byId.get(parent);
    if (!left && ancestor) queue.push(ancestor);
  }
  return anchors;
}

export function representation(records: MilitaryRecord[], options: RepresentationOptions) {
  const profile = options.profile ?? defaultZoomProfile;
  const single = profile.perspective === 'Individual' || options.detail;
  const perspective = profile.perspective === 'Individual' ? 'Physical' : profile.perspective;
  const index = organizationIndex(records);
  const kids = perspective === 'Physical' ? index.physical : index.children(perspective);
  const parentOf = (record: MilitaryRecord) => perspective === 'Physical' ? physicalParent(record) : parentIn(record, perspective);
  const poses = resolvePoses(records);
  const anchors = commandAnchors(records, perspective);
  const allowed = options.isolate ? new Set([options.isolate, ...descendants(options.isolate, kids).map((item) => item.id)]) : undefined;
  const sharesPhysicalFormation = (record: MilitaryRecord, anchorId: string) => {
    let parent = physicalParent(record);
    while (parent) {
      if (parent === anchorId) return true;
      const ancestor = index.byId.get(parent);
      parent = ancestor ? physicalParent(ancestor) : undefined;
    }
    return false;
  };
  const markers = new Map<string, Marker>();
  const hidden = new Map<string, string>();
  const pending = records.filter((record) => {
    const parent = parentOf(record);
    return !parent || !index.byId.has(parent) || (!!allowed && !allowed.has(parent) && allowed.has(record.id));
  }).map((record) => ({ record, anchor: undefined as Marker | undefined, manual: undefined as Expansion | undefined }));
  const visited = new Set<string>();
  while (pending.length) {
    const { record, anchor, manual } = pending.pop()!;
    if (visited.has(record.id) || (allowed && !allowed.has(record.id))) continue;
    visited.add(record.id);
    const explicit = options.overrides?.get(record.id);
    const pose = poses.get(record.id), coordinates = pose?.coordinates ?? anchors.get(record.id);
    let visibleAnchor = anchor;
    const visibility = isEntity(record) ? record.mapVisibility : undefined;
    if (coordinates && visibility !== 'Hidden') {
      const limits = profile.dispersionOverrides ?? {};
      const limit = anchor ? limits['record:' + anchor.id] ?? limits['kind:' + anchor.record.kind] ??
        limits['domain:' + domains[anchor.record.kind]] ?? profile.dispersionKm : profile.dispersionKm;
      const near = anchor && geographicOffset(anchor.coordinates, coordinates).distance <= limit * 1000 &&
        (perspective === 'Physical' || (record.kind !== 'ship' && record.kind !== 'naval') || sharesPhysicalFormation(record, anchor.id));
      const forced = manual === 'one' || manual === 'all' || !!explicit;
      const threshold = isEntity(record) && record.position.mode === 'independent'
        ? record.independentMinZoom ?? zoomThreshold(record, profile) : zoomThreshold(record, profile);
      const collapse = anchor && near && visibility !== 'Always visible' &&
        ((manual === 'collapse' && !explicit) || (!single && !forced && options.zoom < threshold));
      if (collapse) {
        anchor.represented++;
        hidden.set(record.id, anchor.id);
      } else {
        if (anchor && !near) anchor.dispersed = true;
        visibleAnchor = { id: record.id, record, coordinates, heading: pose?.heading ?? 0, represented: 0, dispersed: false, derived: !pose };
        markers.set(record.id, visibleAnchor);
      }
    }
    for (const child of kids.get(record.id) ?? []) pending.push({
      record: child, anchor: visibleAnchor, manual: explicit ?? (manual === 'one' ? undefined : manual),
    });
  }
  return { markers, hidden };
}

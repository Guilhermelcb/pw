import type { Feature, Scenario } from '../model.js';
import { physicalParent, resolvePoses, type Location } from '../military/positions.js';
import { isEntity, type MilitaryRecord } from '../military/schema.js';
import { containsPoint } from '../terrain/overrides.js';
import { routeGeodesicPieces } from '../terrain/route-spatial.js';
import { EdgeIndex, geodesicPieces, unwrapPath, type RouteSegment } from '../terrain/spatial.js';
import { interpolate, metresBetween, pointAt, routeMetrics } from '../movement/geometry.js';
import type { MovementExecution } from '../movement/records.js';
import type { MovementOrder } from '../movement/schema.js';
import { defaultCampaign, defaultRegionId, type Campaign, type CampaignRegion, type SubjectClock } from './schema.js';

type RegionScenario = Pick<Scenario, 'features' | 'campaign'>;
type Shape = { region: CampaignRegion; rings: Location[][][]; bbox: [number, number, number, number] };
const iso = (ms: number) => new Date(ms).toISOString();
export const movable = new Set(['ground', 'naval', 'ship']);

/** Independent positions that can have a simulation clock, including stationary installation hosts. */
export function isClockRoot(record: MilitaryRecord | undefined): boolean {
  return !!record && isEntity(record) && record.position.mode === 'independent' && (movable.has(record.kind) || record.kind === 'installation');
}
/** Position tolerance (metres) used to recognise the pose the engine last committed. */
export const clockPositionMetres = 1;

const shapeCache = new WeakMap<Feature[], WeakMap<CampaignRegion[], { shapes: Shape[]; edges: EdgeIndex<Shape> }>>();
/** Indexed region boundaries in precedence order. The default region has no shape. */
export function regionShapes(s: RegionScenario) {
  let byRegions = shapeCache.get(s.features);
  if (!byRegions) { byRegions = new WeakMap(); shapeCache.set(s.features, byRegions); }
  const cached = byRegions.get(s.campaign.regions);
  if (cached) return cached;
  const features = new Map(s.features.map((item) => [item.id, item]));
  const shapes: Shape[] = [];
  for (const region of s.campaign.regions) {
    const g = region.boundaryFeatureId ? features.get(region.boundaryFeatureId)?.geometry : undefined;
    if (!g || (g.type !== 'Polygon' && g.type !== 'MultiPolygon')) continue;
    const rings = (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).map((polygon) => polygon.map((ring, i) => {
      const points = unwrapPath(ring);
      if (!i) return points;
      const shift = Math.round((polygon[0][0][0] - points[0][0]) / 360) * 360;
      return points.map(([x, y]): Location => [x + shift, y]);
    }));
    const all = rings.flatMap((polygon) => polygon[0]);
    shapes.push({ region, rings, bbox: [Math.min(...all.map((p) => p[0])), Math.min(...all.map((p) => p[1])),
      Math.max(...all.map((p) => p[0])), Math.max(...all.map((p) => p[1]))] });
  }
  const value = { shapes, edges: new EdgeIndex(shapes.flatMap((shape) => shape.rings.flatMap((polygon) => polygon.map((points) => ({ points, value: shape }))))) };
  byRegions.set(s.campaign.regions, value);
  return value;
}

export const defaultRegion = (campaign: Campaign) => campaign.regions.find((item) => item.isDefault)!;
export const regionById = (campaign: Campaign, id: string) => campaign.regions.find((item) => item.id === id) ?? defaultRegion(campaign);

/** The first defined region (in list order) whose boundary contains the point, otherwise the default region. */
export function regionAt(s: RegionScenario, point: Location) {
  for (const shape of regionShapes(s).shapes) if (containsPoint(shape, point)) return shape.region;
  return defaultRegion(s.campaign);
}

/** Independent ground and naval movement roots and their current poses. */
export function movementRoots(records: MilitaryRecord[]) {
  const poses = resolvePoses(records);
  return records.filter((item) => isEntity(item) && movable.has(item.kind) && item.position.mode === 'independent')
    .map((record) => ({ record, pose: poses.get(record.id) })).filter((item) => !!item.pose);
}
// Record arrays are replaced, never mutated, once a scenario is built, so the index can be cached by identity like the
// poses in resolvePoses. Without it, a pass over every subject (region reassignment, advancement) is quadratic.
const recordIndex = new WeakMap<MilitaryRecord[], Map<string, MilitaryRecord>>();
export function physicalRoot(records: MilitaryRecord[], id: string) {
  let byId = recordIndex.get(records);
  if (!byId) recordIndex.set(records, byId = new Map(records.map((item) => [item.id, item])));
  let current = byId.get(id), guard = 0;
  while (current && guard++ < 256) {
    const parent = physicalParent(current);
    if (!parent) return current.id;
    current = byId.get(parent);
  }
  return current?.id;
}

export const clockFor = (campaign: Campaign, subjectId: string) => campaign.subjects.find((item) => item.subjectId === subjectId);
export const transferFor = (campaign: Campaign, subjectId: string) => campaign.transfers.find((item) => item.subjectId === subjectId);

/**
 * The region whose clock governs a subject. A pending transfer keeps its origin region. A stored clock keeps its
 * region while the subject stays where the engine left it; an administrative reposition reassigns it by position.
 * Attached entities and hosted passengers follow their movement root.
 */
export function governingRegion(s: Pick<Scenario, 'features' | 'campaign' | 'military'>, subjectId: string) {
  const root = physicalRoot(s.military.records, subjectId) ?? subjectId;
  const transfer = transferFor(s.campaign, root);
  if (transfer) return regionById(s.campaign, transfer.fromRegionId);
  const pose = resolvePoses(s.military.records).get(root);
  const row = clockFor(s.campaign, root);
  if (row && (!pose || metresBetween(pose.coordinates, row.position) <= clockPositionMetres)) return regionById(s.campaign, row.regionId);
  return pose ? regionAt(s, pose.coordinates) : defaultRegion(s.campaign);
}

/** The campaign time up to which a subject has been simulated. Without a stored clock it shares its region's clock. */
export function subjectTime(s: Pick<Scenario, 'features' | 'campaign' | 'military'>, subjectId: string) {
  const root = physicalRoot(s.military.records, subjectId) ?? subjectId;
  return clockFor(s.campaign, root)?.lastSimulatedAt ?? governingRegion(s, root).at;
}

export const executionClock = (execution: Pick<MovementExecution, 'conditionClockStart' | 'elapsedSeconds'>) =>
  execution.conditionClockStart ? Date.parse(execution.conditionClockStart) + execution.elapsedSeconds * 1000 : undefined;

/**
 * The first point after `from` (and at or before `to`) where the route leaves `regionId`. Region boundary edges are
 * intersected with the route's stored geodesic pieces, the same continuous tests used for terrain and crossings.
 */
export function boundaryCrossing(s: RegionScenario, order: MovementOrder, from: number, to: number, regionId: string) {
  return crossingAlong(s, routeGeodesicPieces(order).flat(), from, to, routeMetrics(order).metres, regionId, (distance) => pointAt(order, distance));
}

export function flightBoundary(s: RegionScenario, from: Location, to: Location, regionId: string) {
  const distance = metresBetween(from, to);
  return crossingAlong(s, geodesicPieces([{ from, end: to, distance, at: 0 }]), 0, distance, Infinity, regionId,
    (at) => interpolate(from, to, Math.min(1, at / distance)));
}

function crossingAlong(s: RegionScenario, pieces: RouteSegment[], from: number, to: number, total: number,
  regionId: string, positionAt: (distance: number) => Location | undefined) {
  const { edges, shapes } = regionShapes(s);
  if (!shapes.length || to <= from) return undefined;
  const cuts: number[] = [];
  let atStart = false;
  for (const piece of pieces) {
    if (piece.at + piece.distance < from || piece.at > to) continue;
    for (const hit of edges.intersections(piece)) {
      // v0.6.3: a boundary at the route's end is an arrival, not a transfer; one at the current position is decided below.
      if (hit.at > from + 0.01 && hit.at <= to + 1e-6 && hit.at < total - 0.01) cuts.push(hit.at);
      else if (Math.abs(hit.at - from) <= 0.01) atStart = true;
    }
  }
  cuts.sort((a, b) => a - b);
  // v0.6.3: a formation standing exactly on a boundary (for example where its previous route ended) that moves into
  // another region transfers before it moves, instead of entering the other region unsynchronized.
  if (atStart) {
    const next = cuts[0] ?? to;
    const probe = positionAt(Math.min(from + Math.max(0.005, Math.min(0.5, (next - from) / 2)), Math.max(to, from + 0.01)));
    const after = probe ? regionAt(s, probe) : undefined;
    if (after && after.id !== regionId) return { at: from, regionId: after.id };
  }
  for (let i = 0; i < cuts.length; i++) {
    if (i && cuts[i] - cuts[i - 1] < 0.01) continue;
    const next = cuts.find((value) => value > cuts[i] + 0.01) ?? Math.min(to, cuts[i] + 1);
    const probe = positionAt(Math.min(cuts[i] + Math.max(0.005, Math.min(0.5, (next - cuts[i]) / 2)), Math.max(to, cuts[i] + 0.01)));
    const after = probe ? regionAt(s, probe) : undefined;
    if (after && after.id !== regionId) return { at: cuts[i], regionId: after.id };
  }
  return undefined;
}

/**
 * Keep simulation clocks consistent with physical membership. Entities that are no longer independent clock roots
 * lose their own clock and follow their root. An entity that becomes independent inherits its former root's clock, so
 * detaching neither repeats nor skips simulated time.
 */
type ClockScenario = Pick<Scenario, 'military' | 'campaign'> & Partial<Pick<Scenario, 'features'>>;
export function syncSubjectClocks(before: ClockScenario | undefined, after: ClockScenario): Campaign {
  const campaign = after.campaign;
  if (before && before.military.records === after.military.records) return campaign;
  const records = after.military.records, byId = new Map(records.map((item) => [item.id, item]));
  let subjects = campaign.subjects.filter((row) => isClockRoot(byId.get(row.subjectId)));
  if (before) {
    const poses = resolvePoses(records);
    const previous = new Map(before.military.records.map((item) => [item.id, item]));
    for (const record of records) {
      const old = previous.get(record.id);
      if (!isClockRoot(record) || !old || isClockRoot(old) || subjects.some((row) => row.subjectId === record.id)) continue;
      const root = physicalRoot(before.military.records, record.id);
      const inherited = root ? clockFor(before.campaign, root) : undefined;
      const pose = poses.get(record.id);
      if (inherited && pose) subjects = [...subjects, { ...inherited, subjectId: record.id, position: pose.coordinates, override: undefined }];
    }
  }
  if (before) {
    // v0.6.3: attaching a root that was simulated further than its new root advances the new root's clock to the later
    // time. The attached entity's elapsed time is never simulated again; the new root skips the gap rather than
    // giving the attached entity duplicate movement or consumption.
    const poses = resolvePoses(records);
    for (const old of before.military.records) {
      const current = byId.get(old.id);
      if (!isClockRoot(old) || !current || isClockRoot(current)) continue;
      const root = physicalRoot(records, current.id);
      if (!root || root === current.id || !isClockRoot(byId.get(root))) continue;
      const features = after.features ?? before.features ?? [];
      const former = Date.parse(subjectTime({ features: before.features ?? features, military: before.military, campaign: before.campaign }, old.id));
      const scenario = { features, military: after.military, campaign: { ...campaign, subjects } };
      const target = Date.parse(subjectTime(scenario, root));
      const pose = poses.get(root);
      if (!(former > target) || !pose) continue;
      const row = subjects.find((item) => item.subjectId === root);
      const next = { subjectId: root, regionId: row?.regionId ?? governingRegion(scenario, root).id, lastSimulatedAt: new Date(former).toISOString(),
        position: pose.coordinates, override: row?.override };
      subjects = row ? subjects.map((item) => item === row ? next : item) : [...subjects, next];
    }
  }
  if (subjects.length === campaign.subjects.length && subjects.every((row, i) => row === campaign.subjects[i])) return campaign;
  return { ...campaign, subjects, revision: crypto.randomUUID() };
}

/** Record that a subject has been simulated up to `at` at its current pose. Clocks never move backwards. */
export function touchClock(campaign: Campaign, row: SubjectClock): Campaign {
  const existing = clockFor(campaign, row.subjectId);
  const next = { ...row, lastSimulatedAt: iso(Math.max(Date.parse(row.lastSimulatedAt), existing ? Date.parse(existing.lastSimulatedAt) : -Infinity)),
    override: row.override ?? existing?.override };
  return { ...campaign, revision: crypto.randomUUID(),
    subjects: existing ? campaign.subjects.map((item) => item.subjectId === row.subjectId ? next : item) : [...campaign.subjects, next] };
}

/**
 * Migrate a scenario without regional clocks: one default campaign-wide region at the scenario campaign date. Each
 * subject whose latest execution was manually advanced beyond that date keeps a clock at the end of its committed
 * progress, so regional advancement never repeats movement it already received.
 */
export function migrateCampaign(raw: { campaignDate?: unknown; executions?: unknown }): Campaign {
  const at = typeof raw.campaignDate === 'string' && Number.isFinite(Date.parse(raw.campaignDate)) ? new Date(raw.campaignDate).toISOString() : undefined;
  const campaign = defaultCampaign(at);
  const start = Date.parse(campaign.regions[0].at);
  const latest = new Map<string, MovementExecution>();
  for (const item of (Array.isArray(raw.executions) ? raw.executions : []) as MovementExecution[]) {
    const prior = latest.get(item.subjectId);
    if (!prior || prior.createdAt.localeCompare(item.createdAt) < 0) latest.set(item.subjectId, item);
  }
  for (const execution of latest.values()) {
    const clock = executionClock(execution);
    if (clock !== undefined && clock > start && Array.isArray(execution.lastCommittedPosition))
      campaign.subjects.push({ subjectId: execution.subjectId, regionId: defaultRegionId, lastSimulatedAt: iso(clock), position: execution.lastCommittedPosition });
  }
  return campaign;
}

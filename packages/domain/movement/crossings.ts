import { z } from 'zod';
import type { Feature, Scenario } from '../model.js';
import { fingerprint } from '../hash.js';
import { geographicOffset, longitude, type Location } from '../military/positions.js';
import type { Bounds, TerrainSource } from '../../terrain-data/provider.js';
import { boundsContain } from '../../terrain-data/provider.js';
import { containsPoint, overrideIndex, overridesAt } from '../terrain/overrides.js';
import { routeGeodesicPieces } from '../terrain/route-spatial.js';
import { EdgeIndex, SpatialIndex, boxOf, geodesicPieces, unwrapPath } from '../terrain/spatial.js';
import { effectiveInfrastructure, interpretInfrastructure } from './characteristics.js';
import { interpolate, metresBetween, routeMetrics } from './geometry.js';
import { modesFor } from './orders.js';
import type { MovementOrder } from './schema.js';

type Context = Pick<Scenario, 'id' | 'features' | 'layers' | 'infrastructureConditions' | 'mobility'>;
export const crossingBinding = z.object({ transportId: z.string(), part: z.number().int().nonnegative(), waterId: z.string(),
  ordinal: z.number().int().nonnegative(), station: z.number().nonnegative(), source: z.string() });
export const crossingMetadata = z.object({ bindings: z.array(crossingBinding), sourceId: z.string().optional(),
  discovery: z.enum(['Inferred', 'Documented', 'Administrator-defined', 'Campaign-constructed']),
  permittedProfiles: z.array(z.string()).optional(), damagedPermittedProfiles: z.array(z.string()).optional(),
  maximumLoadTonnes: z.number().finite().positive().optional(), damagedMaximumLoadTonnes: z.number().finite().positive().optional(),
  waterSpanMetres: z.number().finite().positive().max(100_000).optional(), damagedDelaySeconds: z.number().finite().nonnegative().optional(), delaySeconds: z.number().finite().nonnegative().optional() });
export type Binding = z.infer<typeof crossingBinding>;
export type Structure = {
  id: string; name: string; point: Location; binding: Binding; kind: 'Roads' | 'Railways'; waterName: string;
  classification: z.infer<typeof crossingMetadata>['discovery']; feature?: Feature; waterFeature?: Feature; needsReview?: boolean; width?: number;
};
type Water = { id: string; name: string; source: string; feature?: Feature; rings?: Location[][][]; bbox?: Bounds };
type GeometryIndex = GeometryIndexParts;
type Transport = { feature: Feature; part: number; points: Location[]; kind: Structure['kind'] };
const traceKinds = new Set(['Roads', 'Railways']);
const coordinate = ([x, y]: number[]): Location => [x, y];
const waterCrossing = (s: Feature) => s.geometry.type === 'Point' && s.properties.crossingRecord !== undefined;
const layerIndex = new WeakMap<Feature[], WeakMap<Scenario['layers'], GeometryIndex>>();
const recentIndexes = new Map<string, GeometryIndex>();
const roadGeometry = new WeakMap<Feature['geometry'], { points: Location[]; bbox: Bounds }[]>();
const same = <T,>(a: T[], b?: T[]) => !!b && a.length === b.length && a.every((item, i) => item === b[i]);

function paths(feature: Feature) {
  const g = feature.geometry;
  return g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
}
function* buildWater(features: Feature[]): Generator<void, EdgeIndex<Water>> {
  const edges: { points: Location[]; value: Water }[] = [];
  for (const feature of features) {
    yield;
    const water = { id: feature.id, name: feature.name, source: feature.id, feature };
    for (const line of paths(feature)) edges.push({ points: line.map(coordinate), value: water });
    const g = feature.geometry;
    for (const polygon of g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []) {
      const rings = polygon.map((ring) => unwrapPath(ring));
      const value = { ...water, rings: [rings], bbox: boxOf(rings[0]) };
      for (const ring of rings) edges.push({ points: ring, value });
    }
  }
  return new EdgeIndex(edges);
}

function* build(s: Context, previous?: GeometryIndexParts): Generator<void, GeometryIndexParts> {
  const kinds = new Map(s.layers.filter((layer) => !layer.referenceOnly).map((layer) => [layer.id, layer.kind]));
  const transportation: Feature[] = [], transportKinds: string[] = [], rivers: Feature[] = [];
  const points = new Map<string, Feature>(), linked = new Map<string, Feature[]>();
  for (const feature of s.features) {
    yield;
    const kind = kinds.get(feature.layerId);
    if (!kind || feature.properties.referenceOnly === true || feature.properties.excludeFromSimulation === true) continue;
    if (traceKinds.has(kind ?? '') && paths(feature).length) {
      transportation.push(feature);
      transportKinds.push(kind!);
    }
    if (kind === 'Rivers') rivers.push(feature);
    if (feature.geometry.type !== 'Point' || !(feature.properties.crossing || feature.properties.bridgeId || waterCrossing(feature))) continue;
    points.set(feature.id, feature);
    const metadata = crossingMetadata.safeParse(feature.properties.crossingRecord);
    const ids = new Set(metadata.success ? metadata.data.bindings.map((item) => item.transportId) : []);
    if (Array.isArray(feature.properties.transportIds)) for (const id of feature.properties.transportIds) if (typeof id === 'string') ids.add(id);
    if (typeof feature.properties.bridgeId === 'string') ids.add('bridge:' + feature.properties.bridgeId);
    for (const id of ids) {
      const list = linked.get(id) ?? [];
      list.push(feature); linked.set(id, list);
    }
  }
  const cachedTransport = same(transportation, previous?.transportation) && same(transportKinds, previous?.transportKinds) ? previous : undefined;
  const positions: { bbox: Bounds; value: Transport }[] = [];
  const byTransport = cachedTransport?.byTransport ?? new Map<string, Transport>();
  if (!cachedTransport) for (const [i, feature] of transportation.entries()) {
    yield;
    let components = roadGeometry.get(feature.geometry);
    if (!components) {
      components = paths(feature).map((line) => {
        const points = line.map(coordinate);
        const bbox = boxOf(unwrapPath(geodesicPieces(toSegments(points)).flatMap((piece) => [piece.from, piece.end])));
        return { points, bbox };
      });
      roadGeometry.set(feature.geometry, components);
    }
    for (const [part, { points, bbox }] of components.entries()) {
      const value = { feature, part, points, kind: transportKinds[i] as Structure['kind'] };
      positions.push({ bbox, value }); byTransport.set(JSON.stringify([feature.id, part]), value);
    }
  }
  const water = previous && same(rivers, previous.rivers) ? previous.water : yield* buildWater(rivers);
  yield;
  const entries = cachedTransport?.entries ?? positions.map(({ value }) => value);
  return { transportation, transportKinds, rivers, transports: cachedTransport?.transports ?? new SpatialIndex(positions),
    entries, byTransport, water, points, linked };
}

type GeometryIndexParts = { transportation: Feature[]; transportKinds: string[]; rivers: Feature[]; transports: SpatialIndex<Transport>;
  entries: Transport[]; byTransport: Map<string, Transport>; water: EdgeIndex<Water>; points: Map<string, Feature>; linked: Map<string, Feature[]> };

function indexCache(s: Context) {
  let layers = layerIndex.get(s.features);
  if (!layers) { layers = new WeakMap(); layerIndex.set(s.features, layers); }
  return layers;
}

function cacheIndex(s: Context, index: GeometryIndex) {
  indexCache(s).set(s.layers, index);
  recentIndexes.delete(s.id);
  recentIndexes.set(s.id, index);
  if (recentIndexes.size > 4) recentIndexes.delete(recentIndexes.keys().next().value!);
  return index;
}

function indexFor(s: Context) {
  const cached = indexCache(s).get(s.layers);
  if (cached) return cached;
  const work = build(s, recentIndexes.get(s.id));
  let step = work.next();
  while (!step.done) step = work.next();
  return cacheIndex(s, step.value);
}

const yieldDiscovery = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
async function regionIndex(s: Context, signal?: AbortSignal) {
  const cached = indexCache(s).get(s.layers);
  if (cached) return cached;
  const work = build(s, recentIndexes.get(s.id));
  let step = work.next(), deadline = performance.now() + 12;
  while (!step.done && !signal?.aborted) {
    step = work.next();
    if (performance.now() > deadline && !step.done) {
      await yieldDiscovery();
      deadline = performance.now() + 12;
    }
  }
  return step.done && !signal?.aborted ? cacheIndex(s, step.value) : undefined;
}
function toSegments(points: Location[]) {
  let at = 0;
  return points.slice(1).map((end, i) => {
    const from = points[i], distance = metresBetween(from, end), result = { from, end, distance, at };
    at += distance;
    return result;
  });
}
/**
 * The beginning of another component of the same kind that shares this endpoint (within 0.5 m), oriented away from it
 * and cut to `metres`. The straightest continuation is chosen where several components meet.
 */
function connectedStub(index: GeometryIndex, transport: Transport, end: Location, inner: Location | undefined, metres: number) {
  if (!end || !inner) return undefined;
  const pad = 0.00002;
  let best: { feature: Feature; points: Location[]; score: number; key: string } | undefined;
  for (const other of index.transports.query([end[0] - pad, end[1] - pad, end[0] + pad, end[1] + pad])) {
    if (other === transport || other.kind !== transport.kind || other.points.length < 2) continue;
    const first = metresBetween(other.points[0], end) <= 0.5, last = metresBetween(other.points.at(-1)!, end) <= 0.5;
    if (!first && !last) continue;
    const ordered = first ? other.points : [...other.points].reverse();
    const points: Location[] = [end];
    let travelled = 0;
    for (let i = 1; i < ordered.length && travelled < metres; i++) {
      const step = metresBetween(ordered[i - 1], ordered[i]);
      if (travelled + step >= metres) { points.push(interpolate(ordered[i - 1], ordered[i], (metres - travelled) / step)); travelled = metres; }
      else { points.push(ordered[i]); travelled += step; }
    }
    if (points.length < 2) continue;
    const incoming = geographicOffset(inner, end), outgoing = geographicOffset(end, points[1]);
    const score = (incoming.east * outgoing.east + incoming.north * outgoing.north) / ((incoming.distance * outgoing.distance) || 1);
    if (!best || score > best.score) best = { feature: other.feature, points, score, key: JSON.stringify([other.feature.id, other.part]) };
  }
  return best;
}
function riverHits(source: TerrainSource) { return source.rivers; }
function polygonEdges(source: TerrainSource) {
  // Vector sources expose authored river-area outlines independently of shoreline polygons.
  return source.riverAreas;
}

const rawCache = new WeakMap<EdgeIndex<Water>, WeakMap<Feature['geometry'], Map<string, { key: object[]; width: number; values: Structure[] }>>>();
function rawCrossings(index: GeometryIndex, transport: Transport, sources: readonly TerrainSource[], maxWidth: number) {
  let cache = rawCache.get(index.water);
  if (!cache) { cache = new WeakMap(); rawCache.set(index.water, cache); }
  let components = cache.get(transport.feature.geometry);
  if (!components) { components = new Map(); cache.set(transport.feature.geometry, components); }
  const componentKey = JSON.stringify([transport.feature.id, transport.feature.name, transport.part, transport.kind]);
  const datasets = sources.flatMap((source) => [riverHits(source), polygonEdges(source)].filter((item) => item !== undefined));
  // Connected components of the same kind extend the tested line, so a river met where two features join is found.
  const stub = maxWidth + 50;
  const before = connectedStub(index, transport, transport.points[0], transport.points[1], stub);
  const after = connectedStub(index, transport, transport.points.at(-1)!, transport.points.at(-2)!, stub);
  const key = [...datasets, before?.feature.geometry ?? index, after?.feature.geometry ?? index];
  const prior = components.get(componentKey);
  if (prior && prior.width === maxWidth && prior.key.length === key.length && prior.key.every((item, i) => item === key[i])) return prior.values;
  const ownSegments = toSegments(transport.points), ownLength = ownSegments.reduce((sum, item) => sum + item.distance, 0);
  const prefix = before ? [...before.points].reverse().slice(0, -1) : [];
  const offset = prefix.length ? toSegments([...prefix, transport.points[0]]).reduce((sum, item) => sum + item.distance, 0) : 0;
  const line = [...prefix, ...transport.points, ...(after ? after.points.slice(1) : [])];
  const segments = toSegments(line), sections = geodesicPieces(segments);
  const total = sections.at(-1);
  if (!total) return [];
  const length = total.at + total.distance;
  // Each hit belongs to exactly one component. A hit at a shared endpoint belongs to the lower-keyed of the two components.
  const own = JSON.stringify([transport.feature.id, transport.part]);
  const owned = (at: number) => {
    const station = at - offset;
    if (station < -0.01 || station > ownLength + 0.01) return false;
    if (station <= 0.01) return !before || own < before.key;
    if (station >= ownLength - 0.01) return !!after && own < after.key;
    return true;
  };
  const along = (at: number) => {
    const section = segments.find((item) => item.distance > 0 && item.at + item.distance >= at);
    return section ? interpolate(section.from, section.end, (at - section.at) / section.distance) : line.at(-1)!;
  };
  const signedSide = (point: Location, [a, b]: [Location, Location]) => {
    const dx = longitude(b[0] - a[0]), dy = b[1] - a[1];
    return (dx * (point[1] - a[1]) - dy * longitude(point[0] - a[0])) / Math.hypot(dx, dy);
  };
  const hits: { at: number; water: Water; width?: number }[] = [];
  const areas = new Map<Water, number[]>();
  for (const section of sections) {
    const authored = index.water.intersections(section);
    const external = sources.flatMap((source) => (riverHits(source)?.intersections(section) ?? []).map((hit) => ({
      ...hit, value: { id: hit.value.id, name: hit.value.name, source: source.manifest.id } as Water,
    })));
    for (const hit of [...authored, ...external]) {
      if (hit.value.rings) {
        const cuts = areas.get(hit.value) ?? [];
        cuts.push(hit.at); areas.set(hit.value, cuts);
        continue;
      }
      // Opposite sides within the same line component. A touch or a bank endpoint is not a crossing.
      if (hit.at <= 0.25 || hit.at >= length - 0.25) continue;
      const before = along(Math.max(0, hit.at - 1)), after = along(Math.min(length, hit.at + 1)), point = along(hit.at);
      const waterBefore = metresBetween(hit.edge[0], point) < 0.15 ? hit.previous : hit.edge[0];
      const waterAfter = metresBetween(hit.edge[1], point) < 0.15 ? hit.next : hit.edge[1];
      if (!waterBefore || !waterAfter) continue;
      const transverse: [Location, Location] = [waterBefore, waterAfter];
      const a = signedSide(before, transverse), b = signedSide(after, transverse);
      const c = signedSide(waterBefore, [before, after]), d = signedSide(waterAfter, [before, after]);
      if (a * b < 0 && c * d < 0 && Math.min(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d)) > 1e-9)
        hits.push({ at: hit.at, water: hit.value });
    }
    for (const source of sources) for (const hit of polygonEdges(source)?.intersections(section) ?? []) {
      const cuts = areas.get(hit.value) ?? [];
      cuts.push(hit.at); areas.set(hit.value, cuts);
    }
  }
  for (const [water, cuts] of areas) {
    const sorted = cuts.sort((a, b) => a - b).filter((value, i) => i === 0 || value - cuts[i - 1] > 0.1);
    for (let i = 1; i < sorted.length; i++) {
      const width = sorted[i] - sorted[i - 1], at = sorted[i - 1] + width / 2;
      if (width <= maxWidth && sorted[i - 1] > 0.25 && sorted[i] < length - 0.25 &&
          containsPoint(water as Required<Pick<Water, 'rings' | 'bbox'>>, along(at))) hits.push({ at, water, width });
    }
  }
  const latest = new Map<string, number>(), counts = new Map<string, number>();
  const values: Structure[] = [];
  const kept: { at: number; water: Water }[] = [];
  const authored = (water: Water) => !!water.feature;
  const duplicateDistance = Math.max(25, maxWidth / 2);
  // Authored hydrography takes precedence over an imported river at the same place; imported duplicates are dropped.
  const ordered = hits.sort((a, b) => a.at - b.at || Number(authored(b.water)) - Number(authored(a.water)));
  for (const { at, water, width } of ordered) {
    if (at - (latest.get(water.id) ?? -Infinity) <= 0.25) continue;
    if (width !== undefined && hits.some((hit) => hit.width === undefined && hit.water.id === water.id && Math.abs(hit.at - at) <= width / 2)) continue;
    if (!authored(water) && hits.some((hit) => authored(hit.water) && Math.abs(hit.at - at) <= duplicateDistance)) continue;
    if (!authored(water) && kept.some((hit) => !authored(hit.water) && hit.water.source !== water.source && Math.abs(hit.at - at) <= duplicateDistance)) continue;
    kept.push({ at, water });
    latest.set(water.id, at);
    if (!owned(at)) continue;
    const ordinal = counts.get(water.id) ?? 0;
    counts.set(water.id, ordinal + 1);
    const binding = { transportId: transport.feature.id, part: transport.part, waterId: water.id, ordinal, station: Math.max(0, at - offset), source: water.source };
    const identity = [binding.transportId, binding.part, binding.waterId, binding.ordinal];
    values.push({ id: 'crossing-' + fingerprint(identity) + '-' + fingerprint([...identity].reverse()), point: along(at), binding,
      name: transport.feature.name + (transport.kind === 'Railways' ? ' railway bridge' : ' road bridge'), waterName: water.name,
      classification: 'Inferred', kind: transport.kind, width, waterFeature: water.feature });
  }
  components.set(componentKey, { key, width: maxWidth, values });
  return values;
}

function applyAssociations(s: Context, index: GeometryIndex, transport: Transport, items: Structure[], at: string) {
  const road = transport.feature;
  const effective = effectiveInfrastructure(s, road, at);
  if (!effective.available) return [];
  const match = s.mobility.rules.crossingMatchMetres ?? 25;
  const explicit = [...new Set([...(index.linked.get(road.id) ?? []),
    ...(index.linked.get('bridge:' + road.properties.bridgeId) ?? [])])];
  const overrides = overrideIndex(s.features, s.layers);
  const associated = items.flatMap((candidate) => {
    if (candidate.waterFeature && !effectiveInfrastructure(s, candidate.waterFeature, at).available) return [];
    if (overridesAt(overrides, candidate.point, at).some((item) =>
      ['Documented', 'Fictional', 'Interpreted'].includes(item.fields.evidence) && item.fields.excludedHydrology?.includes(candidate.binding.waterId))) return [];
    const eligible = explicit.filter((reference) => {
      const p = reference.geometry.type === 'Point' ? coordinate(reference.geometry.coordinates) : undefined;
      if (!p || metresBetween(p, candidate.point) > match) return false;
      const record = crossingMetadata.safeParse(reference.properties.crossingRecord);
      if (record.success && !record.data.bindings.some((binding) =>
        binding.transportId === road.id && binding.part === candidate.binding.part && binding.waterId === candidate.binding.waterId)) return false;
      const source = interpretInfrastructure(reference);
      if (!source.crossing) return false;
      return items.filter((slot) => slot.binding.waterId === candidate.binding.waterId && metresBetween(slot.point, p) <= match).length === 1;
    });
    if (eligible.length === 1) {
      const feature = eligible[0], metadata = crossingMetadata.safeParse(feature.properties.crossingRecord);
      return [{ ...candidate, feature, id: feature.id, name: feature.name,
        classification: metadata.success ? metadata.data.discovery : 'Documented' as const }];
    }
    const former = index.points.get(candidate.id);
    if (former || eligible.length > 1) return [{ ...candidate, feature: former, needsReview: true }];
    // An explicit structure identified directly on a road applies at its sole mapped water crossing.
    if (items.length === 1 && road.properties.crossing !== undefined && effective.crossing) return [{ ...candidate, feature: road, classification: 'Documented' as const }];
    return [candidate];
  });
  for (const feature of explicit) {
    if (associated.some((candidate) => candidate.feature?.id === feature.id) || feature.geometry.type !== 'Point') continue;
    const metadata = crossingMetadata.safeParse(feature.properties.crossingRecord);
    if (metadata.success || !interpretInfrastructure(feature).crossing) continue;
    const point = coordinate(feature.geometry.coordinates);
    const projection = projectAlong(point, geodesicPieces(toSegments(transport.points)));
    if (!projection || projection.error > 2 || items.some((candidate) => metresBetween(candidate.point, point) <= match)) continue;
    associated.push({ id: feature.id, name: feature.name, feature, point, classification: 'Documented', kind: transport.kind,
      binding: { transportId: road.id, part: transport.part, waterId: feature.id, station: projection.at, ordinal: 0, source: feature.id },
      waterName: feature.name });
  }
  return associated;
}

function projectAlong(point: Location, sections: ReturnType<typeof geodesicPieces>) {
  let best: { at: number; error: number } | undefined;
  for (const section of sections) {
    if (section.distance <= 0) continue;
    const vector = geographicOffset(section.from, section.end), position = geographicOffset(section.from, point);
    const fraction = Math.max(0, Math.min(1, (vector.north * position.north + vector.east * position.east) / (vector.north ** 2 + vector.east ** 2)));
    const error = metresBetween(interpolate(section.from, section.end, fraction), point);
    if (!best || error < best.error) best = { at: section.at + fraction * section.distance, error };
  }
  return best;
}

export async function discoverCrossingsInView(s: Context, sources: readonly TerrainSource[], at: string, bounds: Bounds, signal?: AbortSignal) {
  await yieldDiscovery();
  if (signal?.aborted) return [];
  const index = await regionIndex(s, signal), result: Structure[] = [];
  if (!index) return result;
  let deadline = performance.now() + 12;
  for (const transport of index.transports.query(bounds)) {
    if (signal?.aborted) return [];
    result.push(...applyAssociations(s, index, transport, rawCrossings(index, transport, sources, s.mobility.rules.inferredRiverWidthMetres ?? 250), at)
      .filter((item) => boundsContain(bounds, item.point)));
    if (performance.now() > deadline) {
      await yieldDiscovery();
      deadline = performance.now() + 12;
    }
  }
  return result;
}

export function discoverCrossings(s: Context, sources: readonly TerrainSource[], at: string, bounds?: Bounds) {
  const index = indexFor(s);
  const entries = bounds ? index.transports.query(bounds) : index.entries;
  return entries.flatMap((transport) => applyAssociations(s, index, transport,
    rawCrossings(index, transport, sources, s.mobility.rules.inferredRiverWidthMetres ?? 250), at))
    .filter((item) => !bounds || boundsContain(bounds, item.point));
}
export function transportCrossings(s: Context, sources: readonly TerrainSource[], at: string, id: string, part: number) {
  const index = indexFor(s), transport = index.byTransport.get(JSON.stringify([id, part]));
  return transport ? applyAssociations(s, index, transport,
    rawCrossings(index, transport, sources, s.mobility.rules.inferredRiverWidthMetres ?? 250), at) : [];
}

export function crossingState(s: Context, structure: Structure, at: string, profiles?: { id?: string; crossingLoadTonnes?: number }[]) {
  const feature = structure.feature;
  const time = effectiveInfrastructure(s, feature ?? { id: structure.id, name: structure.name, layerId: '',
    properties: { condition: 'Operational', crossing: 'bridge' }, geometry: { type: 'Point', coordinates: structure.point }, createdAt: at, updatedAt: at }, at);
  const meta = crossingMetadata.safeParse(feature?.properties.crossingRecord);
  const damaged = time.condition === 'Damaged';
  const allowed = meta.success ? (damaged ? meta.data.damagedPermittedProfiles : undefined) ?? meta.data.permittedProfiles : undefined;
  const cap = meta.success ? (damaged ? meta.data.damagedMaximumLoadTonnes : undefined) ?? meta.data.maximumLoadTonnes : undefined;
  const unavailable = !time.available || time.crossingAvailable === false || ['Closed', 'Destroyed', 'Under repair'].includes(time.condition);
  const prohibited = !!allowed?.length && !!profiles?.some((profile) => !profile.id || !allowed.includes(profile.id));
  const overCapacity = cap !== undefined && profiles?.some((profile) => profile.crossingLoadTonnes !== undefined && profile.crossingLoadTonnes > cap);
  const unknownLoad = cap !== undefined && profiles?.some((profile) => profile.crossingLoadTonnes === undefined);
  const closed = unavailable || prohibited || overCapacity || unknownLoad || time.crossing === 'none';
  const status = closed ? 'Impassable' : structure.needsReview || time.condition === 'Unknown' ? 'Unknown' : 'Passable';
  const crossing = time.crossing ?? 'bridge';
  return { crossing, condition: time.condition, status: status as 'Passable' | 'Unknown' | 'Impassable',
    conditionRevision: time.conditionRevision, conditionId: time.conditionId,
    waterSpanMetres: meta.success ? meta.data.waterSpanMetres : undefined,
    delaySeconds: meta.success ? (damaged ? meta.data.damagedDelaySeconds : undefined) ?? meta.data.delaySeconds : undefined,
    reason: prohibited ? 'The crossing restricts this formation’s movement profiles.' :
      overCapacity ? 'A configured movement load exceeds the crossing limit.' :
        unknownLoad ? 'A movement load must be specified to validate the crossing limit.' : time.crossing === 'none' ? 'This location has an explicitly absent crossing.'
      : unavailable ? 'The crossing is ' + (time.available ? time.condition.toLowerCase() : 'unavailable') + '.'
      : structure.needsReview ? 'The crossing association needs review after source geometry changed.'
      : structure.classification === 'Inferred' ? 'Inferred ' + (structure.kind === 'Railways' ? 'railway bridge' : 'road bridge') + '.'
      : 'Documented ' + crossing + '.' };
}

/** Associate only crossings on the actual traced component and the travelled slice on that component. */
export function crossingsOnRoute(s: Context & Pick<Scenario, 'movementModes'>, order: MovementOrder, sources: readonly TerrainSource[], at: string) {
  const result: { structure: Structure; legId: string; at: number }[] = [];
  const modes = new Map(modesFor(s).map((item) => [item.id, item]));
  for (const [i, leg] of routeMetrics(order).legs.entries()) {
    const trace = leg.leg.trace?.start;
    const kind = modes.get(leg.leg.mode)?.infrastructure;
    const sections = routeGeodesicPieces(order)[i];
    if (trace && traceKinds.has(kind ?? '')) {
      for (const structure of transportCrossings(s, sources, at, trace.featureId, trace.component)) {
        if (structure.kind !== kind) continue;
        const best = projectAlong(structure.point, sections);
        if (best && best.error < 2) result.push({ structure, legId: leg.leg.id, at: best.at });
      }
    }
    if (!kind && modes.get(leg.leg.mode)?.domain === 'ground') {
      const waypoint = order.waypoints.find((item) => item.id === leg.leg.to);
      const feature = waypoint?.crossingId && indexFor(s).points.get(waypoint.crossingId);
      if (!waypoint || !feature || feature.geometry.type !== 'Point') continue;
      const point = coordinate(feature.geometry.coordinates);
      if (metresBetween(point, waypoint.coordinates) > 2) continue;
      const record = crossingMetadata.safeParse(feature.properties.crossingRecord);
      const binding = record.success ? record.data.bindings[0] : undefined;
      const structure = binding && transportCrossings(s, sources, at, binding.transportId, binding.part).find((item) => item.id === feature.id);
      if (structure) result.push({ structure, legId: leg.leg.id, at: leg.start + leg.length });
      else if (!record.success && interpretInfrastructure(feature).crossing) result.push({ legId: leg.leg.id, at: leg.start + leg.length,
        structure: { id: feature.id, name: feature.name, feature, point, classification: 'Documented', kind: 'Roads', waterName: feature.name,
          binding: { transportId: feature.id, part: 0, waterId: feature.id, station: 0, ordinal: 0, source: feature.id } } });
    }
  }
  return result.sort((a, b) => a.at - b.at);
}

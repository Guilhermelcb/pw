import type { Feature, Scenario } from '../model.js';
import { fingerprint } from '../hash.js';
import { longitude, type Location } from '../military/positions.js';
import { continuousLine, pointAt, routeMetrics } from '../movement/geometry.js';
import { infrastructureIndex, getComponent } from '../movement/infrastructure.js';
import { effectiveInfrastructure } from '../movement/characteristics.js';
import { modesFor } from '../movement/orders.js';
import type { MovementOrder } from '../movement/schema.js';
import { describeSubject, type MovementSubject } from '../movement/subjects.js';
import type { Dependencies, ExecutionDiagnostic, RouteAssessment, RouteInterval } from '../movement/records.js';
import { formationGroundSpeed, navalSpeed, profileFor, transitionSeconds, type PieceInput } from '../mobility/evaluate.js';
import type { TerrainSource, Bounds } from '../../terrain-data/provider.js';
import { overrideIndex, overridesInBounds } from './overrides.js';
import { sampleTerrain } from './sampling.js';
import type { TerrainSample } from './schema.js';

export type AssessmentEnvironment = { sources: readonly TerrainSource[]; requestedKnots?: number; at?: string };
export type AssessmentScenario = Pick<Scenario, 'id' | 'campaignDate' | 'military' | 'features' | 'layers' | 'orders' | 'movementModes' |
  'mobility' | 'infrastructureConditions' | 'terrain'>;

/** Route bounding box [west, south, east, north]; west > east crosses the Date Line. */
export function routeBounds(order: MovementOrder, padding = 0.02): Bounds {
  const points = continuousLine(routeMetrics(order).legs.flatMap((leg) => leg.vertices));
  if (!points.length) return [0, 0, 0, 0];
  let w = Infinity, e = -Infinity, s = Infinity, n = -Infinity;
  for (const [x, y] of points) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  if (e - w >= 359) return [-180, Math.max(-90, s - padding), 180, Math.min(90, n + padding)];
  return [longitude(w - padding), Math.max(-90, s - padding), longitude(e + padding), Math.min(90, n + padding)];
}
const boxCache = new WeakMap<Feature, Bounds>();
function featureBox(feature: Feature): Bounds {
  const cached = boxCache.get(feature);
  if (cached) return cached;
  const coords: number[][] = [];
  const walk = (value: unknown) => { if (Array.isArray(value) && typeof value[0] === 'number') coords.push(value as number[]); else if (Array.isArray(value)) value.forEach(walk); };
  walk(feature.geometry.coordinates);
  const line = continuousLine(coords.map(([x, y]) => [x, y] as Location));
  const box: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of line) { box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y); }
  boxCache.set(feature, box);
  return box;
}
function intersects([w, s, e, n]: Bounds, box: Bounds) {
  if (box[1] > n || box[3] < s) return false;
  const east = w <= e ? e : e + 360;
  return [0, 360, -360].some((shift) => box[0] + shift <= east && box[2] + shift >= w);
}
const linearKinds = new Set(['Roads', 'Railways', 'Rivers', 'Sea lanes']);
/** Infrastructure and hydrography features relevant to a route's bounding box. */
export function relevantFeatures(scenario: Pick<Scenario, 'features' | 'layers'>, bounds: Bounds) {
  const kinds = new Map(scenario.layers.map((layer) => [layer.id, layer.kind]));
  return scenario.features.filter((feature) => {
    const kind = kinds.get(feature.layerId);
    const crossing = feature.geometry.type === 'Point' && (feature.properties.crossing !== undefined || feature.properties.bridge === true || feature.properties.junction === true);
    return (linearKinds.has(kind ?? '') || crossing) && intersects(bounds, featureBox(feature));
  });
}
const routeFingerprint = (order: MovementOrder) => fingerprint([order.waypoints.map((item) => item.coordinates),
  order.legs.map((leg) => [leg.mode, leg.vertices ?? null, leg.trace ?? null])]);

/** Dependency revisions for a route assessment. Only overrides and conditions near the route are included. */
export function assessmentDependencies(scenario: AssessmentScenario, order: MovementOrder, env: AssessmentEnvironment, subject = describeSubject(scenario.military.records, order.subjectId)): Dependencies {
  const bounds = routeBounds(order);
  const overrides = overridesInBounds(overrideIndex(scenario.features, scenario.layers), bounds);
  const features = relevantFeatures(scenario, bounds);
  const ids = new Set(features.map((feature) => feature.id));
  return {
    route: routeFingerprint(order),
    subject: subject?.structureSignature ?? 'missing',
    datasets: fingerprint([env.sources.map((source) => [source.manifest.id, source.manifest.revision]), scenario.terrain.datasets.map((item) => [item.id, item.revision])]),
    overrides: fingerprint(overrides.map((item) => [item.id, item.revision, item.layer, item.fields.enabled])),
    conditions: fingerprint(scenario.infrastructureConditions.filter((item) => ids.has(item.featureId)).map((item) => [item.id, item.revision, item.enabled])),
    infrastructure: fingerprint(features.map((feature) => [feature.id, feature.updatedAt])),
    rules: fingerprint([scenario.mobility, modesFor(scenario), env.requestedKnots ?? null, env.at ?? null]),
  };
}

/** Planar segment intersection in an unwrapped longitude frame. Returns the fraction along a→b. */
function crossingFraction(a: Location, b: Location, c: Location, d: Location) {
  const shift = (p: Location): Location => [a[0] + longitude(p[0] - a[0]), p[1]];
  const [B, C, D] = [shift(b), shift(c), shift(d)];
  const r = [B[0] - a[0], B[1] - a[1]], q = [D[0] - C[0], D[1] - C[1]];
  const denominator = r[0] * q[1] - r[1] * q[0];
  if (Math.abs(denominator) < 1e-15) return undefined;
  const t = ((C[0] - a[0]) * q[1] - (C[1] - a[1]) * q[0]) / denominator;
  const u = ((C[0] - a[0]) * r[1] - (C[1] - a[1]) * r[0]) / denominator;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : undefined;
}
const lines = (feature: Feature): Location[][] => feature.geometry.type === 'LineString' ? [feature.geometry.coordinates.map(([x, y]) => [x, y] as Location)]
  : feature.geometry.type === 'MultiLineString' ? feature.geometry.coordinates.map((line) => line.map(([x, y]) => [x, y] as Location)) : [];

/** Datasets coarser than this cannot on their own block movement at land/water boundaries. */
export const coarseResolutionMeters = 2000;
function evidenceOf(sample: TerrainSample): PieceInput['surfaceEvidence'] {
  const source = sample.sources.surface ?? sample.sources.landFraction;
  if (!source) return undefined;
  if (source.layer !== 'dataset') return ['Documented', 'Interpreted', 'Fictional'].includes(source.evidence) ? 'documented' : 'coarse';
  return source.evidence === 'Coarse reference' || (source.resolutionMeters ?? Infinity) > coarseResolutionMeters ? 'coarse' : 'fine';
}
const slopeBucket = (slope?: number) => slope === undefined ? 'u' : String(Math.floor(slope / 2));

/**
 * Sample the stored route geometry against effective terrain and movement rules. Each leg is divided into pieces no longer
 * than the sampling distance; each piece is sampled at its midpoint and evaluated; consecutive pieces with the same
 * result merge into intervals. The order is not modified.
 */
export function assessRoute(scenario: AssessmentScenario, order: MovementOrder, env: AssessmentEnvironment): RouteAssessment {
  const subject = describeSubject(scenario.military.records, order.subjectId);
  const rules = scenario.mobility.rules;
  const route = routeMetrics(order);
  const step = Math.max(rules.samplingMeters, route.metres / rules.maxSamplesPerRoute);
  const records = new Map(scenario.military.records.map((item) => [item.id, item]));
  const modes = new Map(modesFor(scenario).map((mode) => [mode.id, mode]));
  const index = infrastructureIndex(scenario.features, scenario.layers);
  const overrides = overrideIndex(scenario.features, scenario.layers);
  const at = env.at ?? order.requestedDeparture ?? scenario.campaignDate;
  const diagnostics: ExecutionDiagnostic[] = [];
  const intervals: RouteInterval[] = [];
  const terrainMeters: Record<string, number> = {};
  let elevationMin: number | undefined, elevationMax: number | undefined, slopeMax: number | undefined;
  const naval = subject?.domain === 'naval' && subject ? navalSpeed(subject, records, env.requestedKnots) : undefined;
  const warn = (code: string, message: string, extra: Partial<ExecutionDiagnostic> = {}) => {
    if (!diagnostics.some((item) => item.code === code && item.legId === extra.legId && item.message === message))
      diagnostics.push({ code, severity: 'warning', message, ...extra });
  };
  if (!subject) diagnostics.push({ code: 'subject', severity: 'error', message: 'The movement subject is unavailable.' });
  if (naval && naval.status !== 'Passable') for (const reason of naval.reasons) warn('naval-speed', reason, { entityId: naval.limitingEntityId });
  for (const leg of route.legs) {
    const mode = modes.get(leg.leg.mode);
    const component = leg.leg.trace ? getComponent(index, leg.leg.trace.start) : undefined;
    const road = component ? effectiveInfrastructure(scenario, component.feature, at) : undefined;
    const pieces = Math.max(1, Math.ceil(leg.length / step));
    for (let i = 0; i < pieces && leg.length > 0; i++) {
      const from = leg.start + leg.length * i / pieces, to = leg.start + leg.length * (i + 1) / pieces;
      const point = pointAt(order, (from + to) / 2)!;
      const sample = sampleTerrain(point, { sources: env.sources, overrides, at });
      const t = sample.effective;
      for (const conflict of sample.conflicts)
        warn('override-conflict', 'Overlapping corrections with equal precedence define ' + conflict.property + ': ' + conflict.overrideIds.join(', '), { legId: leg.leg.id });
      if (t.elevationMeters !== undefined) { elevationMin = Math.min(elevationMin ?? Infinity, t.elevationMinMeters ?? t.elevationMeters); elevationMax = Math.max(elevationMax ?? -Infinity, t.elevationMaxMeters ?? t.elevationMeters); }
      if (t.slopeDegrees !== undefined) slopeMax = Math.max(slopeMax ?? 0, t.slopeMaxDegrees ?? t.slopeDegrees);
      const input: PieceInput = { mode: leg.leg.mode, domain: mode?.domain ?? 'ground', infrastructure: mode?.infrastructure, terrain: t,
        completeness: sample.completeness, surfaceEvidence: evidenceOf(sample),
        road: road ? { classification: road.classification, condition: road.available ? road.condition : 'Closed' } : undefined };
      let status: RouteInterval['status'], metersPerHour: number | undefined, limitingEntityId: string | undefined, reasons: string[];
      if (!subject) { status = 'Unknown'; reasons = ['Subject unavailable.']; }
      else if (mode?.domain === 'naval') {
        const land = t.surface === 'land' || (t.landFraction !== undefined && t.landFraction >= 0.95);
        const evidence = input.surfaceEvidence;
        reasons = [...(naval?.reasons ?? [])];
        status = naval?.status ?? 'Unknown';
        metersPerHour = naval?.status === 'Passable' ? naval.metersPerHour : undefined;
        limitingEntityId = naval?.limitingEntityId;
        if (t.surface === undefined && t.landFraction === undefined) {
          reasons.push('Land/water classification is unavailable.');
          if (status === 'Passable') status = 'Unknown';
        } else if (land && (evidence === 'fine' || evidence === 'documented') && rules.navalLandBlocking === 'Fine evidence only' && !leg.leg.trace) {
          status = 'Impassable'; reasons.push('Naval route crosses land (' + (evidence === 'documented' ? 'documented correction' : 'fine analytical raster') + ').');
          diagnostics.push({ code: 'naval-land', severity: 'error', message: 'The naval route crosses land. Adjust the route manually.', legId: leg.leg.id, from, to, evidence });
        } else if (land || t.surface === 'mixed') {
          warn('naval-land-uncertain', 'Coarse or mixed land/water evidence near the naval route. Verify the passage against detailed charts.', { legId: leg.leg.id, from, to, evidence });
        }
      } else {
        const result = formationGroundSpeed(scenario.mobility, subject, records, input);
        status = result.status; metersPerHour = result.status === 'Passable' ? result.metersPerHour : undefined;
        limitingEntityId = result.limitingEntityId; reasons = result.reasons;
        if ((t.surface === 'sea' || t.surface === 'inland-water' || (t.landFraction ?? 1) < 0.5) && mode?.infrastructure)
          warn('infrastructure-over-water', 'Traced infrastructure crosses analytical water; confirm a bridge, causeway or ferry.', { legId: leg.leg.id, from, to });
        else if (status === 'Impassable' && reasons.some((reason) => reason.includes('water')))
          diagnostics.push({ code: 'ground-water', severity: 'error', message: 'Ground movement crosses sea or lake.', legId: leg.leg.id, from, to, evidence: input.surfaceEvidence });
        else if (status === 'Unknown' && reasons.some((reason) => reason.includes('Coarse land/water')))
          warn('ground-water-uncertain', 'Coarse land/water evidence indicates water on this ground route.', { legId: leg.leg.id, from, to, evidence: 'coarse' });
        if (t.surface === 'mixed' && !mode?.infrastructure && status !== 'Impassable')
          warn('coast-mixed', 'The ground route crosses a mixed land and water cell. Verify the coastline.', { legId: leg.leg.id, from, to, evidence: input.surfaceEvidence });
        if ((t.wetness ?? 0) >= 0.3 && !mode?.infrastructure) warn('wetland', 'The route crosses wetland.', { legId: leg.leg.id, from, to });
        if (status === 'Impassable' && reasons.some((reason) => reason.includes('slope'))) warn('slope', 'Slope exceeds a configured limit.', { legId: leg.leg.id, from, to });
      }
      if (sample.completeness !== 'complete' && mode?.domain !== 'naval') warn('terrain-missing', 'Analytical terrain is missing or incomplete for part of this leg.', { legId: leg.leg.id });
      const key = sample.dominantLandCover ?? 'unknown';
      terrainMeters[key] = (terrainMeters[key] ?? 0) + (to - from);
      const previous = intervals.at(-1);
      const terrain = { dominant: sample.dominantLandCover, surface: t.surface, landFraction: t.landFraction, elevation: t.elevationMeters,
        slope: t.slopeDegrees, wetness: t.wetness, completeness: sample.completeness };
      const overridesHere = [...sample.appliedOverrides].sort();
      if (previous && previous.legId === leg.leg.id && previous.status === status && previous.limitingEntityId === limitingEntityId &&
        Math.abs((previous.metersPerHour ?? -1) - (metersPerHour ?? -1)) < 1e-9 && previous.terrain.dominant === terrain.dominant &&
        previous.terrain.surface === terrain.surface && previous.terrain.completeness === terrain.completeness &&
        slopeBucket(previous.terrain.slope) === slopeBucket(terrain.slope) && previous.overrides.join() === overridesHere.join() &&
        previous.reasons.join() === reasons.join()) previous.to = to;
      else intervals.push({ from, to, legId: leg.leg.id, mode: leg.leg.mode, terrain, overrides: overridesHere, status, metersPerHour, limitingEntityId, reasons });
    }
  }
  // Water crossings: intersections between route segments and river lines. Intersection alone never implies a bridge.
  const crossings: RouteAssessment['summary']['crossings'] = [];
  if (subject?.domain === 'ground') {
    const bounds = routeBounds(order);
    const nearby = relevantFeatures(scenario, bounds);
    const kinds = new Map(scenario.layers.map((layer) => [layer.id, layer.kind]));
    const rivers = nearby.filter((feature) => kinds.get(feature.layerId) === 'Rivers');
    const points = nearby.filter((feature) => feature.geometry.type === 'Point');
    const policies = subject.movers.filter((item) => item.kind === 'ground').map((item) => {
      const resolved = profileFor(scenario.mobility, item, records);
      return resolved && 'profile' in resolved ? resolved.profile?.riverCrossing : undefined;
    });
    for (const leg of route.legs) for (const segment of leg.segments) for (const river of rivers) for (const line of lines(river)) for (let j = 0; j < line.length - 1; j++) {
      const fraction = crossingFraction(segment.from, segment.end, line[j], line[j + 1]);
      if (fraction === undefined) continue;
      const distance = segment.at + segment.distance * fraction;
      const where = pointAt(order, distance)!;
      const nearPoint = points.find((feature) => {
        const c = feature.geometry.coordinates as number[];
        return Math.hypot(longitude(c[0] - where[0]) * Math.cos(where[1] * Math.PI / 180), c[1] - where[1]) * 111320 <= 250 &&
          (feature.properties.crossing !== undefined || feature.properties.bridge === true);
      });
      const legMode = modes.get(leg.leg.mode);
      const traced = leg.leg.trace ? getComponent(index, leg.leg.trace.start)?.feature : undefined;
      const documented = nearPoint ?? (traced && (traced.properties.crossing === 'bridge' || traced.properties.bridge === true || traced.properties.bridgeId) ? traced : undefined);
      const state = documented ? effectiveInfrastructure(scenario, documented, at) : undefined;
      const kind = state?.crossing ?? (river.properties.crossing === 'ford' ? 'ford' : undefined);
      let status: 'Passable' | 'Unknown' | 'Impassable', reason: string;
      if (state && (state.condition === 'Destroyed' || state.condition === 'Closed' || state.crossingAvailable === false || !state.available)) {
        status = policies.every((policy) => policy === 'Allowed') && !leg.leg.trace ? 'Passable' : 'Impassable';
        reason = 'The documented ' + (kind ?? 'crossing') + ' is ' + (state.available ? state.condition.toLowerCase() : 'unavailable on this date') + '.';
      } else if (kind) { status = 'Passable'; reason = 'Documented ' + kind + '.'; }
      else if (!leg.leg.trace && leg.leg.mode && !legMode?.infrastructure && policies.length && policies.every((policy) => policy === 'Allowed')) {
        status = 'Passable'; reason = 'Mobility profiles allow river crossing without a documented crossing.';
      } else { status = 'Unknown'; reason = 'The route intersects a river without bridge or ford information.'; }
      if (crossings.some((item) => item.featureId === river.id && Math.abs(item.at - distance) < 1)) continue;
      crossings.push({ featureId: river.id, name: river.name, at: distance, legId: leg.leg.id, crossing: kind ?? 'unverified', status, reason });
      if (status !== 'Passable') diagnostics.push({ code: 'river-crossing', severity: status === 'Impassable' ? 'error' : 'warning', message: river.name + ': ' + reason,
        legId: leg.leg.id, featureId: river.id, from: distance, to: distance });
    }
    crossings.sort((a, b) => a.at - b.at);
  }
  // Mode transitions at exact leg boundaries.
  const transitions: RouteAssessment['transitions'] = [];
  const legs = route.legs.filter((leg) => leg.length > 0);
  for (let i = 1; i < legs.length; i++) {
    const before = legs[i - 1], after = legs[i];
    if (before.leg.mode === after.leg.mode) continue;
    const delay = subject ? transitionSeconds(scenario.mobility, subject, records, { infrastructure: modes.get(before.leg.mode)?.infrastructure },
      { infrastructure: modes.get(after.leg.mode)?.infrastructure }) : { status: 'Unknown' as const, seconds: 0, reasons: ['Subject unavailable.'] };
    transitions.push({ at: after.start, fromLegId: before.leg.id, toLegId: after.leg.id, fromMode: before.leg.mode, toMode: after.leg.mode,
      seconds: delay.seconds, status: delay.status, reasons: delay.reasons });
    for (const reason of delay.reasons) warn('transition', reason, { legId: after.leg.id });
  }
  const unknownMeters = intervals.filter((item) => item.status === 'Unknown').reduce((sum, item) => sum + item.to - item.from, 0);
  const impassableMeters = intervals.filter((item) => item.status === 'Impassable').reduce((sum, item) => sum + item.to - item.from, 0);
  const known = intervals.every((item) => item.status === 'Passable') && transitions.every((item) => item.status === 'Passable');
  const duty = subject?.domain === 'ground' ? dutyCycle(scenario, subject, records) : undefined;
  const movingSeconds = known ? intervals.reduce((sum, item) => sum + (item.to - item.from) / item.metersPerHour! * 3600, 0) : undefined;
  const blocked = impassableMeters > 0 || crossings.some((item) => item.status === 'Impassable') || diagnostics.some((item) => item.severity === 'error');
  const incomplete = !known || crossings.some((item) => item.status === 'Unknown');
  const dependencies = assessmentDependencies(scenario, order, env, subject);
  return {
    id: crypto.randomUUID(), orderId: order.id, orderRevision: order.revision, createdAt: new Date().toISOString(), policy: rules.policy,
    dependencies, fingerprint: fingerprint(dependencies), intervals, diagnostics, transitions,
    speed: { knots: naval?.status === 'Passable' ? naval.knots : undefined, limitingEntityId: naval?.limitingEntityId, dutyCycle: duty },
    summary: {
      totalMeters: route.metres, byMode: Object.fromEntries(route.byMode), terrainMeters, unknownMeters, impassableMeters,
      elevationMin, elevationMax, slopeMax, movingSeconds, transitionSeconds: transitions.every((item) => item.status === 'Passable') ? transitions.reduce((sum, item) => sum + item.seconds, 0) : undefined,
      excludes: [...(duty === undefined && subject?.domain === 'ground' ? ['Rest periods, duty cycles and daily movement limits are not configured and are excluded.'] : []),
        'Fuel, ammunition and supply consumption are not calculated in this release.'],
      feasibility: blocked ? 'Blocked' : incomplete ? 'Incomplete' : diagnostics.some((item) => item.severity === 'warning') ? 'Feasible with warnings' : 'Feasible',
      crossings,
    },
  };
}

function dutyCycle(scenario: AssessmentScenario, subject: MovementSubject, records: ReadonlyMap<string, Scenario['military']['records'][number]>) {
  let value: number | undefined;
  for (const entity of subject.movers.filter((item) => item.kind === 'ground')) {
    const resolved = profileFor(scenario.mobility, entity, records);
    const cycle = resolved && 'profile' in resolved ? resolved.profile?.dutyCycle : undefined;
    if (cycle === undefined) return undefined;
    value = Math.min(value ?? 1, cycle);
  }
  return value;
}

/** Whether a stored assessment still matches its dependencies, and which ones changed. */
export function assessmentState(scenario: AssessmentScenario, order: MovementOrder, assessment: RouteAssessment | undefined, env: AssessmentEnvironment) {
  if (!assessment) return { state: 'Not assessed' as const, changed: [] as string[] };
  const current = assessmentDependencies(scenario, order, env);
  const changed = (Object.keys(current) as (keyof Dependencies)[]).filter((key) => current[key] !== assessment.dependencies[key]);
  return { state: changed.length ? 'Stale' as const : 'Current' as const, changed };
}

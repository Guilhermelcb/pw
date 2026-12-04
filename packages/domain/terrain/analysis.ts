import type { Feature, Scenario } from '../model.js';
import { fingerprint } from '../hash.js';
import type { Location } from '../military/positions.js';
import { metresBetween, pointAt, routeMetrics } from '../movement/geometry.js';
import { infrastructureIndex, getComponent } from '../movement/infrastructure.js';
import { effectiveInfrastructure } from '../movement/characteristics.js';
import { modesFor } from '../movement/orders.js';
import type { MovementOrder } from '../movement/schema.js';
import { describeSubject, type MovementSubject } from '../movement/subjects.js';
import type { Dependencies, ExecutionDiagnostic, RouteAssessment, RouteInterval } from '../movement/records.js';
import { KNOT_METRES_PER_HOUR } from '../mobility/schema.js';
import { formationGroundSpeed, navalSpeed, profileFor, transitionSeconds, type PieceInput } from '../mobility/evaluate.js';
import type { TerrainSource, Bounds } from '../../terrain-data/provider.js';
import { effectiveAt, overrideIndex, overridesAt } from './overrides.js';
import { sampleTerrain, sortedSources, streamTerrain } from './sampling.js';
import { corridor, featureIndex, isCrossing, referenceEvidence, routeBounds, routeCuts, routeFingerprint, vectorSurface } from './route-spatial.js';
import type { TerrainSample } from './schema.js';

export type AssessmentEnvironment = { sources: readonly TerrainSource[]; requestedKnots?: number; at?: string };
export type AssessmentScenario = Pick<Scenario, 'id' | 'campaignDate' | 'military' | 'features' | 'layers' | 'orders' | 'movementModes' |
  'mobility' | 'infrastructureConditions' | 'terrain'>;

export { routeBounds } from './route-spatial.js';
export const relevantFeatures = (scenario: Pick<Scenario, 'features' | 'layers'>, bounds: Bounds) => featureIndex(scenario).features.query(bounds);
const campaignAt = (scenario: AssessmentScenario, order: MovementOrder, env: AssessmentEnvironment) =>
  env.at ?? order.requestedDeparture ?? scenario.campaignDate;

/** Dependency revisions for a route assessment. Only overrides and conditions near the route are included. */
export function assessmentDependencies(scenario: AssessmentScenario, order: MovementOrder, env: AssessmentEnvironment, subject = describeSubject(scenario.military.records, order.subjectId)): Dependencies {
  const overrides = corridor(order, overrideIndex(scenario.features, scenario.layers).spatial);
  const features = corridor(order, featureIndex(scenario).features);
  const at = campaignAt(scenario, order, env);
  return {
    route: routeFingerprint(order),
    subject: subject?.structureSignature ?? 'missing',
    datasets: fingerprint([env.sources.map((source) => [source.manifest.id, source.manifest.revision, source.manifest.assetSha256, source.manifest.url]), scenario.terrain.datasets.map((item) => [item.id, item.revision, item.enabled, item.assetSha256, item.url])]),
    overrides: fingerprint(overrides.filter((item) => item.fields.enabled && !item.issue && effectiveAt(item, at)).map((item) => [item.id, item.revision, item.layer]).sort()),
    conditions: fingerprint(features.map((feature) => {
      const state = effectiveInfrastructure(scenario, feature, at);
      return [feature.id, state.condition, state.available, state.crossingAvailable, state.conditionId, state.conditionRevision];
    }).sort()),
    infrastructure: fingerprint(features.map((feature) => [feature.id, feature.updatedAt]).sort()),
    rules: fingerprint([scenario.mobility, modesFor(scenario), env.requestedKnots ?? null, 'vector-boundaries-v1']),
  };
}

/** Datasets coarser than this cannot on their own block movement at land/water boundaries. */
export const coarseResolutionMeters = 2000;
function evidenceOf(sample: TerrainSample): PieceInput['surfaceEvidence'] {
  const source = sample.sources.surface ?? sample.sources.landFraction;
  if (!source) return undefined;
  if (source.layer !== 'dataset') return ['Documented', 'Interpreted', 'Fictional'].includes(source.evidence) ? 'documented' : 'coarse';
  return referenceEvidence(source.evidence) || (source.resolutionMeters ?? Infinity) > coarseResolutionMeters ? 'coarse' : 'fine';
}
const slopeBucket = (slope?: number) => slope === undefined ? 'u' : String(Math.floor(slope / 2));

/**
 * Sample the stored route geometry against effective terrain and movement rules. Each leg is divided into pieces no longer
 * than the sampling distance; each piece is sampled at its midpoint and evaluated; consecutive pieces with the same
 * result merge into intervals. The order is not modified.
 */
function planAssessment(scenario: AssessmentScenario, order: MovementOrder, env: AssessmentEnvironment) {
  const { rules } = scenario.mobility, at = campaignAt(scenario, order, env);
  const route = routeMetrics(order), sources = sortedSources(env.sources);
  return { sources, legs: routeCuts(scenario, order, sources, at, Math.max(rules.samplingMeters, route.metres / rules.maxSamplesPerRoute)) };
}
export function assessRoute(scenario: AssessmentScenario, order: MovementOrder, env: AssessmentEnvironment,
  plan = planAssessment(scenario, order, env), prepared?: TerrainSample[]) : RouteAssessment {
  const subject = describeSubject(scenario.military.records, order.subjectId);
  const rules = scenario.mobility.rules;
  const route = routeMetrics(order);
  const records = new Map(scenario.military.records.map((item) => [item.id, item]));
  const modes = new Map(modesFor(scenario).map((mode) => [mode.id, mode]));
  const index = infrastructureIndex(scenario.features, scenario.layers);
  const overrides = overrideIndex(scenario.features, scenario.layers);
  const at = campaignAt(scenario, order, env);
  const context = { sources: plan.sources, overrides, at };
  const waterEvidence = featureIndex(scenario).features;
  let cursor = 0;
  const availability = new Map<string, number>();
  const crossingNear = (point: Location, traced?: Feature) => {
    const dx = Math.min(180, 0.003 / Math.max(0.01, Math.cos(point[1] * Math.PI / 180)));
    const candidates = waterEvidence.query([point[0] - dx, point[1] - 0.003, point[0] + dx, point[1] + 0.003]).filter(isCrossing);
    const bridgeId = traced?.properties.bridgeId;
    return candidates.filter((feature) => feature.geometry.type === 'Point' &&
      (feature.id === bridgeId || metresBetween(point, [feature.geometry.coordinates[0], feature.geometry.coordinates[1]]) <= 250))
      .sort((a, b) => Number(b.id === bridgeId) - Number(a.id === bridgeId)).map((feature) => effectiveInfrastructure(scenario, feature, at))
      .find((state) => state.crossing && state.crossing !== 'none') ??
      (traced ? effectiveInfrastructure(scenario, traced, at) : undefined);
  };
  const diagnostics: ExecutionDiagnostic[] = [];
  const intervals: RouteInterval[] = [];
  const terrainMeters: Record<string, number> = {};
  let elevationMin: number | undefined, elevationMax: number | undefined, slopeMax: number | undefined;
  const naval = subject?.domain === 'naval' && subject ? navalSpeed(subject, records, env.requestedKnots) : undefined;
  const limits = naval?.ships.flatMap((ship) => [ship.maximumKnots, ship.restrictionKnots].filter((n): n is number => n !== undefined)) ?? [];
  const warn = (code: string, message: string, extra: Partial<ExecutionDiagnostic> = {}) => {
    if (!diagnostics.some((item) => item.code === code && item.legId === extra.legId && item.message === message))
      diagnostics.push({ code, severity: 'warning', message, ...extra });
  };
  if (!subject) diagnostics.push({ code: 'subject', severity: 'error', message: 'The movement subject is unavailable.' });
  if (naval && naval.status !== 'Passable') for (const reason of naval.reasons) warn('naval-speed', reason, { entityId: naval.limitingEntityId });
  for (const [j, leg] of route.legs.entries()) {
    const mode = modes.get(leg.leg.mode);
    const component = leg.leg.trace ? getComponent(index, leg.leg.trace.start) : undefined;
    const road = component ? effectiveInfrastructure(scenario, component.feature, at) : undefined;
    for (const { from, to, point } of plan.legs[j].pieces) {
      const sample = prepared?.[cursor] ?? sampleTerrain(point, context);
      cursor++;
      for (const item of sample.datasets) if (item.state && item.state !== 'available' && item.state !== 'outside') {
        const key = item.id + ' · ' + item.state;
        availability.set(key, (availability.get(key) ?? 0) + to - from);
      }
      const vector = vectorSurface(point, plan.sources, sample);
      const reliable = vector && !referenceEvidence(vector.evidence);
      const t = reliable ? { ...sample.effective, surface: vector.surface,
        landFraction: vector.surface === 'land' ? 1 : ['sea', 'inland-water'].includes(vector.surface ?? '') ? 0 : sample.effective.landFraction } : sample.effective;
      for (const conflict of sample.conflicts)
        warn('override-conflict', 'Overlapping corrections with equal precedence define ' + conflict.property + ': ' + conflict.overrideIds.join(', '), { legId: leg.leg.id });
      if (t.elevationMeters !== undefined) { elevationMin = Math.min(elevationMin ?? Infinity, t.elevationMinMeters ?? t.elevationMeters); elevationMax = Math.max(elevationMax ?? -Infinity, t.elevationMaxMeters ?? t.elevationMeters); }
      if (t.slopeDegrees !== undefined) slopeMax = Math.max(slopeMax ?? 0, t.slopeMaxDegrees ?? t.slopeDegrees);
      const input: PieceInput = { mode: leg.leg.mode, domain: mode?.domain ?? 'ground', infrastructure: mode?.infrastructure, terrain: t,
        completeness: sample.completeness, surfaceEvidence: reliable ? 'documented' : evidenceOf(sample),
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
        }
        if (vector?.surface === 'land' && reliable || land && (rules.navalLandBlocking === 'Fine evidence only' || evidence === 'documented') && (evidence === 'fine' || evidence === 'documented') && !leg.leg.trace) {
          status = 'Impassable'; metersPerHour = undefined;
          reasons.push('The assessed section intersects land.');
          diagnostics.push({ code: 'naval-land', severity: 'error', message: 'The naval route intersects land. Review the plotted section.',
            legId: leg.leg.id, from, to, featureId: vector?.sourceId, evidence: vector?.evidence ?? evidence });
        } else if (land || t.surface === 'mixed' || vector?.surface === 'land') {
          diagnostics.push({ code: 'naval-land-uncertain', severity: 'warning', message: 'Provisional land or mixed shoreline evidence intersects this section.',
            legId: leg.leg.id, from, to, featureId: vector?.sourceId, evidence: vector?.evidence ?? evidence });
        }
      } else {
        const result = formationGroundSpeed(scenario.mobility, subject, records, input);
        status = result.status; metersPerHour = result.status === 'Passable' ? result.metersPerHour : undefined;
        limitingEntityId = result.limitingEntityId; reasons = result.reasons;
        const vectorWater = vector?.surface === 'sea' || vector?.surface === 'inland-water';
        const sampledWater = t.surface === 'sea' || t.surface === 'inland-water' || (t.landFraction ?? 1) < 0.5;
        if (vectorWater || sampledWater) {
          const crossing = (mode?.infrastructure || vectorWater) && crossingNear(point, component?.feature);
          const documentedCrossing = crossing && crossing.crossing && crossing.crossing !== 'none' && !referenceEvidence(crossing.confidence);
          const closed = crossing && (!crossing.available || crossing.crossingAvailable === false || ['Closed', 'Destroyed'].includes(crossing.condition));
          if (closed || (reliable && vectorWater && !mode?.infrastructure && !documentedCrossing)) {
            status = 'Impassable'; metersPerHour = undefined; reasons = [...reasons, closed ? 'The documented crossing is unavailable.' : 'Water intersects the route.'];
          } else if (documentedCrossing && !closed && status === 'Impassable' && reasons.every((reason) => reason.includes('water'))) {
            const allowed = formationGroundSpeed(scenario.mobility, subject, records, { ...input, terrain: { ...t, surface: 'land', landFraction: 1 } });
            status = allowed.status; reasons = allowed.reasons; metersPerHour = allowed.status === 'Passable' ? allowed.metersPerHour : undefined;
          } else if (reliable && vectorWater && !documentedCrossing && mode?.infrastructure && status === 'Passable') {
            status = 'Unknown'; metersPerHour = undefined; reasons = [...reasons, 'A crossing structure or transition is unverified.'];
          }
          if (!documentedCrossing || closed) {
            const blocking = status === 'Impassable';
            diagnostics.push({ code: blocking ? 'ground-water' : 'ground-water-uncertain', severity: blocking ? 'error' : 'warning',
              message: closed ? 'The water crossing is closed or destroyed.' : blocking ? 'The ground route intersects water.' :
                'Water intersects this section. Check crossing conditions and available evidence.',
              legId: leg.leg.id, from, to, featureId: vector?.sourceId, evidence: vector?.evidence ?? input.surfaceEvidence });
          }
        }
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
  const crossings: RouteAssessment['summary']['crossings'] = [];
  if (subject?.domain === 'ground') {
    const policies = subject.movers.filter((item) => item.kind === 'ground').map((item) => {
      const resolved = profileFor(scenario.mobility, item, records);
      return resolved && 'profile' in resolved ? resolved.profile?.riverCrossing : undefined;
    });
    for (const [j, leg] of route.legs.entries()) for (const hit of plan.legs[j].rivers) {
      const where = pointAt(order, hit.at)!;
      if (referenceEvidence(hit.evidence) && overridesAt(overrides, where, at).some((item) =>
        !referenceEvidence(item.fields.evidence) && item.fields.excludedHydrology?.includes(hit.id))) continue;
      const traced = leg.leg.trace ? getComponent(index, leg.leg.trace.start)?.feature : undefined;
      const condition = crossingNear(where, traced);
      const kind = condition?.crossing ?? (hit.feature?.properties.crossing === 'ford' ? 'ford' : undefined);
      const closed = condition && (!condition.available || condition.crossingAvailable === false || ['Closed', 'Destroyed'].includes(condition.condition));
      const allowed = !modes.get(leg.leg.mode)?.infrastructure && policies.length > 0 && policies.every((policy) => policy === 'Allowed');
      const status = closed ? 'Impassable' : kind && kind !== 'none' || allowed ? 'Passable' : 'Unknown';
      const reason = closed ? 'The documented crossing is closed, destroyed or unavailable.'
        : kind && kind !== 'none' ? 'Documented ' + kind + '.' : allowed ? 'The scenario crossing rule allows this crossing.'
        : 'The route intersects a river without a documented crossing.';
      crossings.push({ featureId: hit.id, name: hit.name, at: hit.at, legId: leg.leg.id, crossing: kind ?? 'unverified', status, reason });
      if (status !== 'Passable') diagnostics.push({ code: 'river-crossing', severity: status === 'Impassable' ? 'error' : 'warning',
        message: hit.name + ': ' + reason, legId: leg.leg.id, featureId: hit.id, from: hit.at, to: hit.at, evidence: hit.evidence });
    }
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
    dependencies, fingerprint: fingerprint(dependencies), effectiveAt: at,
    nextEffectiveAt: nextEffectiveBoundary(scenario, order, at),
    dataRecovery: Object.fromEntries(env.sources.flatMap((source) => [...availability.keys()].some((key) => key.startsWith(source.manifest.id + ' · '))
      ? [[source.manifest.id, source.availabilityRevision?.(routeBounds(order)) ?? '']] : [])), intervals, diagnostics: mergeDiagnostics(diagnostics), transitions,
    speed: { requestedKnots: env.requestedKnots, limitMetersPerHour: limits.length ? Math.min(...limits) * KNOT_METRES_PER_HOUR : undefined,
      knots: naval?.status === 'Passable' ? naval.knots : undefined, limitingEntityId: naval?.limitingEntityId, dutyCycle: duty },
    summary: {
      totalMeters: route.metres, byMode: Object.fromEntries(route.byMode), terrainMeters, unknownMeters, impassableMeters,
      elevationMin, elevationMax, slopeMax, movingSeconds, transitionSeconds: transitions.every((item) => item.status === 'Passable') ? transitions.reduce((sum, item) => sum + item.seconds, 0) : undefined,
      excludes: [...(duty === undefined && subject?.domain === 'ground' ? ['Rest periods, duty cycles and daily movement limits are not configured and are excluded.'] : []),
        'Fuel, ammunition and supply consumption are not calculated in this release.'],
      feasibility: blocked ? 'Blocked' : incomplete ? 'Incomplete' : diagnostics.some((item) => item.severity === 'warning') ? 'Feasible with warnings' : 'Feasible',
      crossings, availability: Object.fromEntries(availability),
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
  if (!changed.includes('datasets') && assessment.dataRecovery) {
    const bounds = routeBounds(order);
    if (env.sources.some((source) => {
      const before = assessment.dataRecovery?.[source.manifest.id];
      const after = source.availabilityRevision?.(bounds);
      return before !== undefined && !!after && after !== before;
    })) changed.push('datasets');
  }
  return { state: changed.length ? 'Stale' as const : 'Current' as const, changed };
}

function mergeDiagnostics(rows: ExecutionDiagnostic[]) {
  const last = new Map<string, ExecutionDiagnostic>(), result: ExecutionDiagnostic[] = [];
  for (const row of rows) {
    const key = JSON.stringify([row.code, row.legId, row.featureId, row.severity, row.evidence, row.message]);
    const previous = last.get(key);
    if (previous && previous.to !== undefined && row.from !== undefined && Math.abs(previous.to - row.from) <= 0.0001)
      previous.to = row.to;
    else { const copy = { ...row }; result.push(copy); last.set(key, copy); }
  }
  return result;
}

export function nextEffectiveBoundary(scenario: AssessmentScenario, order: MovementOrder, at: string) {
  const features = corridor(order, featureIndex(scenario).features), ids = new Set(features.map((item) => item.id));
  const boundaries = corridor(order, overrideIndex(scenario.features, scenario.layers).spatial)
    .filter((item) => item.fields.enabled && !item.issue).flatMap((item) => [item.fields.effectiveFrom, item.fields.effectiveUntil]);
  for (const condition of scenario.infrastructureConditions) if (condition.enabled && ids.has(condition.featureId))
    boundaries.push(condition.effectiveFrom, condition.effectiveUntil);
  for (const feature of features) {
    for (const [key, extraDay] of [['effectiveDate', 0], ['endDate', 1]] as const) {
      const value = feature.properties[key];
      if (typeof value !== 'string') continue;
      const day = Date.parse(value.slice(0, 10) + 'T00:00:00Z');
      if (Number.isFinite(day)) boundaries.push(new Date(day + extraDay * 86400000).toISOString());
    }
  }
  const next = boundaries.filter((value): value is string => !!value && Date.parse(value) > Date.parse(at))
    .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  return next && new Date(Date.parse(next)).toISOString();
}

export async function assessRouteStreamed(scenario: AssessmentScenario, order: MovementOrder, env: AssessmentEnvironment) {
  await Promise.all(env.sources.map((source) => source.prepare?.(routeBounds(order))));
  const plan = planAssessment(scenario, order, env);
  const points = plan.legs.flatMap(({ pieces }) => pieces.map((item) => item.point));
  const samples = await streamTerrain(points, { sources: plan.sources, overrides: overrideIndex(scenario.features, scenario.layers),
    at: campaignAt(scenario, order, env) });
  return assessRoute(scenario, order, env, plan, samples);
}

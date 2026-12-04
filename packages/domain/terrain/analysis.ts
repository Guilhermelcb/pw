import type { Scenario } from '../model.js';
import { fingerprint } from '../hash.js';
import { pointAt, routeMetrics } from '../movement/geometry.js';
import { infrastructureIndex, getComponent } from '../movement/infrastructure.js';
import { effectiveInfrastructure } from '../movement/characteristics.js';
import { crossingsOnRoute, crossingState } from '../movement/crossings.js';
import { railConnected, railEntry, railTrace } from '../movement/rail-state.js';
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
  'mobility' | 'infrastructureConditions' | 'terrain'> & Partial<Pick<Scenario, 'executions'>>;

export { routeBounds } from './route-spatial.js';
export const relevantFeatures = (scenario: Pick<Scenario, 'features' | 'layers'>, bounds: Bounds) => featureIndex(scenario).features.query(bounds);
const campaignAt = (scenario: AssessmentScenario, order: MovementOrder, env: AssessmentEnvironment) => {
  const at = env.at ?? order.requestedDeparture ?? scenario.campaignDate;
  const latest = scenario.executions?.filter((item) => item.subjectId === order.subjectId).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))[0];
  if (!latest?.conditionClockStart || latest.orderId === order.id || !['Completed', 'Cancelled'].includes(latest.status)) return at;
  return new Date(Math.max(Date.parse(at), Date.parse(latest.conditionClockStart) + latest.elapsedSeconds * 1000)).toISOString();
};

/** Dependency revisions for a route assessment. Only overrides and conditions near the route are included. */
export function assessmentDependencies(scenario: AssessmentScenario, order: MovementOrder, env: AssessmentEnvironment, subject = describeSubject(scenario.military.records, order.subjectId)): Dependencies {
  const overrides = corridor(order, overrideIndex(scenario.features, scenario.layers).spatial);
  const features = corridor(order, featureIndex(scenario).features).filter((item) => !isCrossing(item));
  const at = campaignAt(scenario, order, env);
  const crossingDetails = Object.fromEntries(crossingsOnRoute(scenario, order, env.sources, at).map(({ structure, legId, at: distance }) => [
    fingerprint([legId, structure.id, distance]), { at: distance, revision: fingerprint([structure.binding, structure.feature?.updatedAt, crossingState(scenario, structure, at)]) },
  ]));
  return {
    route: fingerprint([routeFingerprint(order), order.acknowledgements.filter((item) => item.code === 'naval-detailed-land')]),
    crossings: fingerprint(crossingDetails), crossingDetails,
    subject: subject?.structureSignature ?? 'missing',
    datasets: fingerprint([env.sources.map((source) => [source.manifest.id, source.manifest.revision, source.manifest.assetSha256, source.manifest.url]), scenario.terrain.datasets.map((item) => [item.id, item.revision, item.enabled, item.assetSha256, item.url])]),
    overrides: fingerprint(overrides.filter((item) => item.fields.enabled && !item.issue && effectiveAt(item, at)).map((item) => [item.id, item.revision, item.layer]).sort()),
    conditions: fingerprint(features.map((feature) => {
      const state = effectiveInfrastructure(scenario, feature, at);
      return [feature.id, state.condition, state.available, state.crossingAvailable, state.conditionId, state.conditionRevision];
    }).sort()),
    infrastructure: fingerprint(features.map((feature) => [feature.id, feature.updatedAt]).sort()),
    rules: fingerprint([scenario.mobility, modesFor(scenario), env.requestedKnots ?? null, order.railArrival, railEntry(scenario, order), 'movement-validation-v061']),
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
  const routeCrossings = crossingsOnRoute(scenario, order, env.sources, at);
  const plottedRoute = routeFingerprint(order);
  const profiles = subject?.movers.filter((item) => item.kind === 'ground').map((item) => {
    const resolved = profileFor(scenario.mobility, item, records);
    return resolved && 'profile' in resolved ? resolved.profile : undefined;
  }) ?? [];
  const profileRestrictions = profiles.map((profile) => ({ id: profile?.id, crossingLoadTonnes: profile?.crossingLoadTonnes }));
  const requiresBridge = profiles.some((profile) => profile?.riverCrossing === 'Bridge or documented crossing');
  const offRoadAllowed = profiles.length > 0 && profiles.every((profile) => profile?.riverCrossing === 'Allowed');
  let cursor = 0;
  const availability = new Map<string, number>();
  const diagnostics: ExecutionDiagnostic[] = [];
  const intervals: RouteInterval[] = [];
  const terrainMeters: Record<string, number> = {};
  let elevationMin: number | undefined, elevationMax: number | undefined, slopeMax: number | undefined;
  const naval = subject?.domain === 'naval' && subject ? navalSpeed(subject, records, env.requestedKnots) : undefined;
  const limits = [...(env.requestedKnots !== undefined ? [env.requestedKnots] : []), ...(naval?.ships.flatMap((ship) => [ship.maximumKnots, ship.restrictionKnots].filter((n): n is number => n !== undefined)) ?? [])];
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
    const legCrossings = routeCrossings.filter((hit) => hit.legId === leg.leg.id);
    for (const { from, to, spanFrom, spanTo, point } of plan.legs[j].pieces) {
      const sample = prepared?.[cursor] ?? sampleTerrain(point, context);
      cursor++;
      for (const item of sample.datasets) if (item.state && item.state !== 'available' && item.state !== 'outside') {
        const key = item.id + ' · ' + item.state;
        availability.set(key, (availability.get(key) ?? 0) + to - from);
      }
      const vector = vectorSurface(point, plan.sources, sample);
      const reliable = vector && (!referenceEvidence(vector.evidence) || vector.detailedModern);
      const t = reliable ? { ...sample.effective, surface: vector.surface,
        landFraction: vector.surface === 'land' ? 1 : ['sea', 'inland-water'].includes(vector.surface ?? '') ? 0 : undefined } : sample.effective;
      for (const conflict of sample.conflicts)
        warn('override-conflict', 'Overlapping corrections with equal precedence define ' + conflict.property + ': ' + conflict.overrideIds.join(', '), { legId: leg.leg.id });
      if (t.elevationMeters !== undefined) { elevationMin = Math.min(elevationMin ?? Infinity, t.elevationMinMeters ?? t.elevationMeters); elevationMax = Math.max(elevationMax ?? -Infinity, t.elevationMaxMeters ?? t.elevationMeters); }
      if (t.slopeDegrees !== undefined) slopeMax = Math.max(slopeMax ?? 0, t.slopeMaxDegrees ?? t.slopeDegrees);
      const input: PieceInput = { mode: leg.leg.mode, domain: mode?.domain ?? 'ground', infrastructure: mode?.infrastructure, terrain: t,
        completeness: sample.completeness, surfaceEvidence: reliable ? 'documented' : evidenceOf(sample),
        road: road ? { classification: road.classification, condition: road.available ? road.condition : 'Closed' } : undefined };
      let status: RouteInterval['status'], metersPerHour: number | undefined, limitMetersPerHour: number | undefined, limitingEntityId: string | undefined, reasons: string[];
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
        const documentedLand = vector?.surface === 'land' && !referenceEvidence(vector.evidence);
        const detailedLand = vector?.surface === 'land' && vector.detailedModern;
        const fineLand = !vector && land && (evidence === 'documented' || evidence === 'fine' && rules.navalLandBlocking === 'Fine evidence only');
        const coastFingerprint = detailedLand ? fingerprint([plottedRoute, order.subjectId, leg.leg.id, spanFrom, spanTo,
          vector.sourceId, vector.revision, plan.sources.find((source) => source.manifest.id === vector.sourceId)?.manifest.assetSha256,
          subject.structureSignature, scenario.mobility.rules.detailedCoastTreatment]) : undefined;
        const exception = coastFingerprint && order.acknowledgements.some((item) => item.code === 'naval-detailed-land' &&
          item.fingerprint === coastFingerprint && item.target.legId === leg.leg.id && item.target.featureId === vector?.sourceId &&
          item.target.entityId === order.subjectId);
        if (exception) {
          diagnostics.push({ code: 'naval-coast-exception', severity: 'info', message: 'A recorded shoreline exception applies to this span.',
            legId: leg.leg.id, from, to, featureId: vector?.sourceId, evidence: vector?.evidence });
        } else if (documentedLand || detailedLand && rules.detailedCoastTreatment !== 'Review' || fineLand) {
          status = 'Impassable'; metersPerHour = undefined;
          reasons.push('The assessed section intersects land.');
          diagnostics.push({ code: detailedLand ? 'naval-detailed-land' : 'naval-land', severity: 'error', message: 'The naval route intersects land. Review the plotted section.',
            legId: leg.leg.id, from, to, featureId: vector?.sourceId, evidence: vector?.evidence ?? evidence, fingerprint: coastFingerprint });
        } else if (land || t.surface === 'mixed' || vector?.surface === 'land') {
          diagnostics.push({ code: 'naval-land-uncertain', severity: 'warning', message: 'Provisional land or mixed shoreline evidence intersects this section.',
            legId: leg.leg.id, from, to, featureId: vector?.sourceId, evidence: vector?.evidence ?? evidence,
            reviewRequired: vector?.surface === 'land' || land || undefined });
        }
      } else {
        const result = formationGroundSpeed(scenario.mobility, subject, records, input);
        status = result.status; metersPerHour = result.status === 'Passable' ? result.metersPerHour : undefined;
        limitingEntityId = result.limitingEntityId; reasons = result.reasons;
        const knownSpeeds = result.movers.flatMap(({ result: mover }) => mover.metersPerHour === undefined ? [] : [mover.metersPerHour]);
        if (knownSpeeds.length) limitMetersPerHour = Math.min(...knownSpeeds);
        const vectorWater = vector?.surface === 'sea' || vector?.surface === 'inland-water';
        const sampledWater = t.surface === 'sea' || t.surface === 'inland-water' || (t.landFraction ?? 1) < 0.5;
        if (vectorWater || sampledWater) {
          const widthLimit = rules.inferredRiverWidthMetres ?? 250;
          const hit = (mode?.infrastructure ? legCrossings : routeCrossings).find((candidate) => {
            const scope = candidate.structure.width;
            return scope !== undefined ? vector?.surface === 'inland-water' && Math.abs((from + to) / 2 - candidate.at) <= scope / 2 + 0.1 :
              candidate.structure.classification !== 'Inferred' && spanTo - spanFrom <= (crossingState(scenario, candidate.structure, at).waterSpanMetres ?? widthLimit) &&
              candidate.at >= spanFrom - 1 && candidate.at <= spanTo + 1;
          });
          const crossing = hit && crossingState(scenario, hit.structure, at, profileRestrictions);
          const offRoadRiver = !mode?.infrastructure && vector?.surface === 'inland-water' && offRoadAllowed && plan.legs[j].rivers.some((river) =>
            river.width !== undefined && Math.abs((from + to) / 2 - river.at) <= river.width / 2 + 0.1 &&
            !overridesAt(overrides, point, at).some((item) => item.fields.excludedHydrology?.includes(river.id)));
          const documentedCrossing = crossing?.status === 'Passable' || offRoadRiver;
          const closed = crossing?.status === 'Impassable';
          if (closed || reliable && vectorWater && !mode?.infrastructure && !documentedCrossing) {
            status = 'Impassable'; metersPerHour = undefined; reasons = [...reasons, closed ? crossing.reason : 'Water intersects the route.'];
          } else if (documentedCrossing && status === 'Impassable' && reasons.every((reason) => reason.includes('water'))) {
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
        previous.limitMetersPerHour === limitMetersPerHour && previous.reasons.join() === reasons.join()) previous.to = to;
      else intervals.push({ from, to, legId: leg.leg.id, mode: leg.leg.mode, terrain, overrides: overridesHere, status, metersPerHour, limitMetersPerHour, limitingEntityId, reasons });
    }
  }
  const crossings: RouteAssessment['summary']['crossings'] = [];
  if (subject?.domain === 'ground') {
    const add = (crossing: RouteAssessment['summary']['crossings'][number], evidence?: string) => {
      crossings.push(crossing);
      if (crossing.status !== 'Passable') diagnostics.push({ code: 'river-crossing', severity: crossing.status === 'Impassable' ? 'error' : 'warning',
        message: crossing.name + ': ' + crossing.reason, legId: crossing.legId, featureId: crossing.structureId ?? crossing.featureId,
        from: crossing.at, to: crossing.at, evidence });
    };
    for (const hit of routeCrossings) {
      const state = crossingState(scenario, hit.structure, at, profileRestrictions);
      add({ featureId: hit.structure.binding.waterId, structureId: hit.structure.id, name: hit.structure.waterName,
        at: hit.at, legId: hit.legId, crossing: state.crossing, status: state.status, reason: state.reason,
        discovery: hit.structure.classification, delaySeconds: state.delaySeconds }, hit.structure.classification);
    }
    for (const [j, leg] of route.legs.entries()) for (const hit of plan.legs[j].rivers) {
      if (routeCrossings.some((candidate) => Math.abs(candidate.at - hit.at) < 2 && (candidate.structure.binding.waterId === hit.id || !modes.get(leg.leg.mode)?.infrastructure))) continue;
      // Imported hydrography duplicating an authored river at an associated crossing is the same river.
      if (!hit.feature && routeCrossings.some((candidate) => candidate.structure.waterFeature &&
        Math.abs(candidate.at - hit.at) <= Math.max(25, (rules.inferredRiverWidthMetres ?? 250) / 2))) continue;
      if (hit.feature && !effectiveInfrastructure(scenario, hit.feature, at).available) continue;
      const where = pointAt(order, hit.at)!;
      if (overridesAt(overrides, where, at).some((item) =>
        !referenceEvidence(item.fields.evidence) && item.fields.excludedHydrology?.includes(hit.id))) continue;
      const allowed = !modes.get(leg.leg.mode)?.infrastructure && offRoadAllowed;
      const mandatory = !modes.get(leg.leg.mode)?.infrastructure && requiresBridge;
      add({ featureId: hit.id, name: hit.name, at: hit.at, legId: leg.leg.id, crossing: 'unverified',
        status: allowed ? 'Passable' : mandatory ? 'Impassable' : 'Unknown',
        reason: allowed ? 'The formation’s off-road river policy allows crossing.' : mandatory ? 'The formation requires an applicable documented crossing.' :
          'This river intersection has no applicable crossing.' }, hit.evidence);
    }
    crossings.sort((a, b) => a.at - b.at);
  }
  const transitions: RouteAssessment['transitions'] = [];
  const legs = route.legs.filter((leg) => leg.length > 0);
  const first = legs[0], final = legs.at(-1);
  const initialRail = first && modes.get(first.leg.mode)?.infrastructure === 'Railways';
  const finalRail = final && modes.get(final.leg.mode)?.infrastructure === 'Railways';
  const entry = railEntry(scenario, order), initialTrace = first && railTrace(first.leg);
  // Rail transportation continues on the same or a connected railway component at the committed position.
  const connected = !!(initialRail && entry && !entry.changedParticipants && initialTrace && order.waypoints[0] &&
    railConnected(index.components, entry, initialTrace, order.waypoints[0].coordinates));
  const phase = entry?.phase ?? 'Aboard';
  const continued = connected && phase === 'Aboard';
  const transition = (distance: number, from: { id: string; mode: string }, to: { id: string; mode: string }) => {
    const previous = modes.get(from.mode)?.infrastructure ?? (from.mode === 'rail:aboard' ? 'Railways' : undefined);
    const next = modes.get(to.mode)?.infrastructure;
    const delay = subject ? transitionSeconds(scenario.mobility, subject, records, { infrastructure: previous }, { infrastructure: next })
      : { status: 'Unknown' as const, seconds: 0, reasons: ['Subject unavailable.'] };
    const action = next === 'Railways' && previous !== 'Railways' ? 'Load rail' : previous === 'Railways' && next !== 'Railways' ? 'Unload rail' : undefined;
    transitions.push({ at: distance, fromLegId: from.id, toLegId: to.id, fromMode: from.mode, toMode: to.mode,
      seconds: delay.seconds, status: delay.status, reasons: delay.reasons, action });
    for (const reason of delay.reasons) warn('transition', reason, { legId: to.id, from: distance, to: distance });
  };
  const resumeLoading = connected && phase === 'Loading';
  if (first && entry && !continued && !resumeLoading) {
    transition(0, { id: 'rail:entry', mode: 'rail:aboard' }, { id: 'rail:initial-unload', mode: initialRail ? 'rail:station' : first.leg.mode });
    // An interrupted unloading only needs the time it had left.
    const last = transitions.at(-1)!;
    if (phase === 'Unloading' && entry.remainingSeconds !== undefined && last.status === 'Passable') last.seconds = Math.min(last.seconds, entry.remainingSeconds);
  }
  if (initialRail && !continued) {
    transition(0, { id: 'rail:departure', mode: 'rail:station' }, { ...first.leg, id: 'rail:initial-load' });
    const last = transitions.at(-1)!;
    if (resumeLoading && entry?.remainingSeconds !== undefined && last.status === 'Passable') last.seconds = Math.min(last.seconds, entry.remainingSeconds);
  }
  for (let i = 1; i < legs.length; i++) {
    const before = legs[i - 1], after = legs[i];
    const sameRail = modes.get(before.leg.mode)?.infrastructure === 'Railways' && modes.get(after.leg.mode)?.infrastructure === 'Railways';
    if (before.leg.mode !== after.leg.mode && !sameRail) transition(after.start, before.leg, after.leg);
  }
  if (finalRail && order.railArrival !== 'Remain aboard')
    transition(route.metres, final.leg, { id: 'rail:final-unload', mode: 'rail:station' });
  for (const crossing of crossings) if (crossing.delaySeconds && crossing.status === 'Passable') {
    const leg = order.legs.find((item) => item.id === crossing.legId)!;
    transitions.push({ at: crossing.at, fromLegId: leg.id, toLegId: fingerprint([crossing.structureId, leg.id, crossing.at]),
      fromMode: leg.mode, toMode: leg.mode, seconds: crossing.delaySeconds, status: 'Passable', action: 'Crossing delay', reasons: [] });
  }
  transitions.sort((a, b) => a.at - b.at);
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
    nextEffectiveAt: nextEffectiveBoundary(scenario, order, at, env.sources),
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

/** A changed crossing behind committed progress cannot affect the remaining execution. */
export function dependencyChanges(current: Dependencies, stored: Dependencies, from = 0) {
  return (Object.keys(current) as (keyof Dependencies)[]).filter((key) => {
    if (key === 'crossingDetails' || current[key] === stored[key]) return false;
    if (key !== 'crossings' || from === 0 || !stored.crossingDetails || !current.crossingDetails) return true;
    const remaining = (details: NonNullable<Dependencies['crossingDetails']>) =>
      Object.entries(details).filter(([, item]) => item.at >= from - 0.000001);
    return fingerprint(remaining(current.crossingDetails)) !== fingerprint(remaining(stored.crossingDetails));
  });
}

/** Whether a stored assessment still matches its dependencies, and which ones changed. */
export function assessmentState(scenario: AssessmentScenario, order: MovementOrder, assessment: RouteAssessment | undefined, env: AssessmentEnvironment, from = 0) {
  if (!assessment) return { state: 'Not assessed' as const, changed: [] as string[] };
  const current = assessmentDependencies(scenario, order, env);
  const changed = dependencyChanges(current, assessment.dependencies, from);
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
    const key = JSON.stringify([row.code, row.legId, row.featureId, row.severity, row.evidence, row.message, row.fingerprint, row.reviewRequired]);
    const previous = last.get(key);
    if (previous && previous.to !== undefined && row.from !== undefined && Math.abs(previous.to - row.from) <= 0.0001)
      previous.to = row.to;
    else { const copy = { ...row }; result.push(copy); last.set(key, copy); }
  }
  return result;
}

export function nextEffectiveBoundary(scenario: AssessmentScenario, order: MovementOrder, at: string, sources: readonly TerrainSource[] = [], distance = 0) {
  const features = corridor(order, featureIndex(scenario).features, distance).filter((item) => !isCrossing(item));
  const ids = new Set(features.map((item) => item.id));
  for (const hit of crossingsOnRoute(scenario, order, sources, at)) if (hit.at >= distance - 0.0001) {
    ids.add(hit.structure.id);
    if (hit.structure.feature) ids.add(hit.structure.feature.id);
  }
  const boundaries = corridor(order, overrideIndex(scenario.features, scenario.layers).spatial, distance)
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

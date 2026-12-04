import { assertExecutionConsistency, executionReservations } from './reservations.js';
import type { Scenario } from '../model.js';
import { administrativeEvent, type EventKind, type JournalEvent } from '../military/journal.js';
import { militaryRecordSchema, type MilitaryRecord } from '../military/schema.js';
import { fingerprint } from '../hash.js';
import { assessmentDependencies, assessmentState, dependencyChanges, nextEffectiveBoundary, type AssessmentEnvironment, type AssessmentScenario } from '../terrain/analysis.js';
import { metresBetween, pointAt, routeMetrics, routeProgress, boundaryTolerance } from './geometry.js';
import { editWaypoints, heldParticipants, newOrder, openExecution, reviewState, validateOrder } from './orders.js';
import type { Assumption, MovementExecution, RouteAssessment } from './records.js';
import { defaultModes, type MovementOrder } from './schema.js';
import { railEntry, railTrace } from './rail-state.js';
import { describeSubject } from './subjects.js';
import { ResourceTracker, applyConsumption, consumptionChanges, movementConsumers, type ResourceActivity } from '../resources/consumption.js';

export type ExecutionScenario = AssessmentScenario & Pick<Scenario, 'executions' | 'assessments' | 'journal'>;
const now = () => new Date().toISOString();
const uid = () => crypto.randomUUID();
/** Numerical tolerances: distances in metres, durations in seconds. */
export const executionTolerance = { metres: 1e-6, seconds: 1e-6, positionMetres: 1 };
const actor = 'Local administrator';

export const latestAssessment = (scenario: Pick<Scenario, 'assessments'>, orderId: string) =>
  scenario.assessments.filter((item) => item.orderId === orderId).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))[0];
export const executionFor = (scenario: Pick<Scenario, 'executions'>, orderId: string) =>
  scenario.executions.filter((item) => item.orderId === orderId).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];

export function executionEnvironment(execution: MovementExecution | undefined, env: AssessmentEnvironment, campaignDate: string) {
  if (!execution?.conditionClockStart) return env;
  const gameTime = Date.parse(execution.conditionClockStart) + execution.elapsedSeconds * 1000;
  return { ...env, at: new Date(Math.max(Date.parse(env.at ?? campaignDate), gameTime)).toISOString() };
}

/** Explicit, separable readiness facets of an order. Ready status alone does not imply terrain feasibility. */
export function orderReadiness(scenario: ExecutionScenario, order: MovementOrder, env: AssessmentEnvironment) {
  const planning = reviewState(scenario, order);
  const assessment = latestAssessment(scenario, order.id);
  const execution = executionFor(scenario, order.id);
  const effective = execution && openExecution(execution.status) ? executionEnvironment(execution, env, scenario.campaignDate) : env;
  const terrain = assessmentState(scenario, order, assessment, effective, execution && openExecution(execution.status) ? execution.distanceMeters : 0);
  const feasibility = terrain.state === 'Current' ? assessment!.summary.feasibility : undefined;
  const rules = !assessment ? 'Not evaluated' : assessment.intervals.some((item) => item.status === 'Unknown') ||
    assessment.transitions.some((item) => item.status === 'Unknown') ? 'Incomplete' : 'Available';
  const reasons: string[] = [];
  if (planning !== 'Ready') reasons.push(planning === 'Requires review' ? 'The order requires planning review.' : 'The order is not Ready.');
  if (terrain.state !== 'Current') reasons.push(terrain.state === 'Stale' ? 'The route assessment is stale: ' + terrain.changed.join(', ') + '.' : 'Assess the route first.');
  if (feasibility === 'Blocked') reasons.push('The route assessment found blocking conditions.');
  if (execution && openExecution(execution.status)) reasons.push('An execution is already ' + execution.status.toLowerCase() + '.');
  return { planning, terrain: terrain.state, terrainChanged: terrain.changed, feasibility, rules,
    execution: execution?.status, eligible: !reasons.length, reasons };
}

function rootPose(scenario: ExecutionScenario, subjectId: string) {
  const subject = describeSubject(scenario.military.records, subjectId);
  return { subject, pose: subject?.pose };
}

/** Reasons an execution needs review before it can advance. Previously committed progress is never recalculated. */
export function executionReview(scenario: ExecutionScenario, execution: MovementExecution, env: AssessmentEnvironment) {
  const reasons: { kind: 'order' | 'subject' | 'position' | 'dependencies' | 'participants' | 'conflict'; message: string }[] = [];
  for (const conflict of executionReservations(scenario.military, scenario.executions))
    if (conflict.first === execution.id || conflict.second === execution.id)
      reasons.push({ kind: 'conflict', message: conflict.entity + ' is reserved by another open execution.' });
  const order = scenario.orders.find((item) => item.id === execution.orderId);
  const { subject, pose } = rootPose(scenario, execution.subjectId);
  if (!order) reasons.push({ kind: 'order', message: 'The movement order was removed.' });
  else if (order.revision !== execution.orderRevision) reasons.push({ kind: 'order', message: 'The movement order changed after execution started.' });
  if (!subject?.independent || !pose) reasons.push({ kind: 'subject', message: 'The subject is no longer an independent movement root.' });
  else {
    if (subject.structureSignature !== execution.structureSignature) reasons.push({ kind: 'subject', message: 'Physical membership, roles or movement characteristics changed.' });
    if (metresBetween(pose.coordinates, execution.lastCommittedPosition) > executionTolerance.positionMetres ||
      (execution.lastCommittedHeading !== undefined && Math.abs(((pose.heading - execution.lastCommittedHeading + 540) % 360) - 180) > 0.01))
      reasons.push({ kind: 'position', message: 'The subject was repositioned or rotated administratively. Reconcile it with route progress.' });
    const held = [...heldParticipants(scenario, execution.subjectId)].sort();
    const stored = [...new Set([execution.subjectId, ...execution.participantIds])].sort();
    if (held.join() !== stored.join()) reasons.push({ kind: 'participants', message: 'The physical participants changed.' });
  }
  if (order && reasons.every((item) => item.kind !== 'order')) {
    const current = assessmentDependencies(scenario, order, executionEnvironment(execution, env, scenario.campaignDate), subject);
    const changed = dependencyChanges(current, execution.dependencies, execution.distanceMeters).filter((key) => key !== 'subject');
    if (changed.length) reasons.push({ kind: 'dependencies', message: 'Dependencies changed: ' + changed.join(', ') + '. Reassess the remaining route.' });
  }
  return reasons;
}

function event(scenario: ExecutionScenario, type: EventKind, summary: string, changes: JournalEvent['changes'], reason?: string, codes?: EventKind[]) {
  return administrativeEvent({ scenarioId: scenario.id, campaignDate: scenario.campaignDate }, type, summary, changes, reason, codes);
}
const executionChange = (before: MovementExecution | undefined, after: MovementExecution) => {
  const fields: Record<string, { before?: unknown; after?: unknown }> = {};
  for (const key of ['status', 'distanceMeters', 'elapsedSeconds', 'movingSeconds', 'waitingSeconds', 'transition', 'lastCommittedPosition',
    'lastCommittedHeading', 'assumptions', 'dependencies', 'review', 'participantIds', 'railState', 'completedTransitions'] as const)
    if (JSON.stringify(before?.[key]) !== JSON.stringify(after[key])) fields[key] = { before: before?.[key], after: after[key] };
  return { recordId: after.id, name: 'Execution of ' + after.orderId, fields };
};

export type StartOptions = { headingPolicy?: MovementExecution['headingPolicy']; assumptions?: Omit<Assumption, 'at' | 'actor'>[] };
/** Start executing a Ready order whose current assessment is not blocked. Does not move anything. */
export function startExecution(scenario: ExecutionScenario, orderId: string, env: AssessmentEnvironment, options: StartOptions = {}) {
  const order = scenario.orders.find((item) => item.id === orderId);
  if (!order) throw Error('The movement order is unavailable.');
  const readiness = orderReadiness(scenario, order, env);
  if (!readiness.eligible) throw Error(readiness.reasons.join(' '));
  const { subject, pose } = rootPose(scenario, order.subjectId);
  if (!subject || !pose) throw Error('The movement subject is unavailable.');
  if (metresBetween(pose.coordinates, order.waypoints[0].coordinates) > executionTolerance.positionMetres)
    throw Error('The subject is not at the route origin. Reposition it administratively or rebase the route first.');
  const assessment = latestAssessment(scenario, order.id)!;
  const lastCreation = scenario.executions.reduce((last, item) => Math.max(last, Date.parse(item.createdAt)), 0);
  const time = new Date(Math.max(Date.now(), lastCreation + 1)).toISOString();
  const entry = railEntry(scenario, order);
  const execution: MovementExecution = {
    id: uid(), scenarioId: scenario.id, orderId, orderRevision: order.revision, subjectId: order.subjectId, status: 'Active',
    distanceMeters: 0, elapsedSeconds: 0, conditionClockStart: new Date(Math.max(Date.parse(env.at ?? scenario.campaignDate), Date.parse(assessment.effectiveAt ?? scenario.campaignDate))).toISOString(), movingSeconds: 0, waitingSeconds: 0, completedTransitions: [],
    lastCommittedPosition: pose.coordinates, lastCommittedHeading: subject.domain === 'naval' ? pose.heading : undefined,
    headingPolicy: options.headingPolicy ?? scenario.mobility.rules.navalHeadingPolicy,
    assumptions: (options.assumptions ?? []).map((item) => scopeAssumption(assessment, item, 0)),
    railEntry: entry, railState: entry ? { phase: 'Aboard', featureId: entry.featureId, component: entry.component } : undefined,
    dependencies: assessment.dependencies, structureSignature: subject.structureSignature,
    participantIds: [...subject.active, ...subject.passive].map((item) => item.id),
    createdAt: time, updatedAt: time, revision: uid(),
  };
  assertExecutionConsistency(scenario.military, [...scenario.executions, execution]);
  return { execution, event: event(scenario, 'Execution started', 'Execution started · ' + order.name, [executionChange(undefined, execution)],
    execution.assumptions.map((item) => item.kind + ': ' + item.reason).join(' ') || undefined) };
}

/** Speed for one interval under the policy and the execution's approved assumptions. */
function intervalSpeed(scenario: ExecutionScenario, execution: MovementExecution, interval: RouteAssessment['intervals'][number], duty?: number, limit?: number) {

  const policy = scenario.mobility.rules.policy;
  const factor = duty ?? 1;
  if (interval.status === 'Impassable') return { blocked: 'Impassable: ' + (interval.reasons.join(' ') || 'blocking terrain.') };
  limit = Math.min(limit ?? Infinity, interval.limitMetersPerHour ?? Infinity);
  if (limit <= 0) return { blocked: 'The configured movement limit is zero.' };
  if (interval.status === 'Passable') return { metersPerHour: interval.metersPerHour! * factor };
  const provisional = scopedApproval(execution, 'Provisional speed for unknown intervals', intervalScope(interval));
  if (policy === 'Strict') return { blocked: 'Unknown terrain or movement characteristics under the strict policy: ' + interval.reasons.join(' ') };
  if (!provisional?.metersPerHour) return { blocked: 'Unknown terrain or movement characteristics. Approve a provisional speed to continue: ' + interval.reasons.join(' ') };
  return { metersPerHour: Math.min(provisional.metersPerHour, limit ?? Infinity) * factor, assumption: provisional };
}

export type ExecutionPreview = ReturnType<typeof previewAdvance>;
/**
 * Deterministically advance an execution by a requested duration without changing any state. Position derives from the
 * cumulative route distance; ten one-hour advances equal one ten-hour advance within the documented tolerances.
 */
export function previewAdvance(scenario: ExecutionScenario, executionId: string, requestedSeconds: number, env: AssessmentEnvironment,
  options: { stopAt?: number } = {}) {
  const execution = scenario.executions.find((item) => item.id === executionId);
  if (!execution) throw Error('The execution is unavailable.');
  if (execution.status !== 'Active') throw Error(execution.status === 'Paused' ? 'Resume the execution before advancing it.' : 'The execution has ended.');
  if (!(requestedSeconds > 0) || !Number.isFinite(requestedSeconds)) throw Error('Enter a positive duration.');
  env = executionEnvironment(execution, env, scenario.campaignDate);
  const review = executionReview(scenario, execution, env);
  if (review.length) throw Error('The execution requires review: ' + review.map((item) => item.message).join(' '));
  const order = scenario.orders.find((item) => item.id === execution.orderId)!;
  const assessment = latestAssessment(scenario, order.id);
  if (!assessment || assessmentState(scenario, order, assessment, env, execution.distanceMeters).state !== 'Current') throw Error('Reassess the route before advancing.');
  const { subject, pose } = rootPose(scenario, execution.subjectId);
  const total = routeMetrics(order).metres;
  const tol = executionTolerance.metres;
  const assumptionsUsed = new Map<string, Assumption>();
  const notes: string[] = [];
  const stepStart = Date.parse(env.at ?? scenario.campaignDate);
  const scheduledBoundary = nextEffectiveBoundary(scenario, order, new Date(stepStart).toISOString(), env.sources, execution.distanceMeters);
  const boundary = scheduledBoundary ? (Date.parse(scheduledBoundary) - stepStart) / 1000 : Infinity;
  const stepSeconds = Math.min(requestedSeconds, boundary);
  let d = execution.distanceMeters, remaining = stepSeconds, moving = 0, waiting = 0;
  let transition = execution.transition ? { ...execution.transition } : undefined;
  const completedTransitions = [...execution.completedTransitions];
  let railState = execution.railState;
  let blocked: string | undefined;
  const ruleApproval = (scope: string) => scenario.mobility.rules.policy === 'Strict' ? undefined : scopedApproval(execution, 'Accept rule warnings', scope);
  const crossingAllowed = (item: RouteAssessment['summary']['crossings'][number]) =>
    item.status === 'Passable' || item.status === 'Unknown' && !!ruleApproval(crossingScope(item));
  // Resource consumption accrues inside the same loop as movement, so exhaustion stops progress at the exact distance.
  const tracker = new ResourceTracker(scenario.military.records, scenario.military.settings, movementConsumers(subject));
  const transitionActivity = (action?: string): ResourceActivity => action === 'Load rail' ? 'Loading' : action === 'Unload rail' ? 'Unloading' : 'Waiting';
  const requiredReviews = assessment.diagnostics.filter((item) => item.reviewRequired && item.from !== undefined && item.to !== undefined);
  const guard = assessment.intervals.length + assessment.transitions.length + assessment.summary.crossings.length * 2 + requiredReviews.length * 2 + 16;
  for (let iteration = 0; iteration <= guard && !blocked; iteration++) {
    if (iteration === guard) { blocked = 'Execution stopped: iteration limit reached.'; break; }
    const gate = assessment.summary.crossings.find((item) => Math.abs(item.at - d) <= boundaryTolerance && !crossingAllowed(item));
    if (gate && remaining > executionTolerance.seconds) { blocked = gate.name + ': ' + gate.reason; break; }
    if (transition) {
      const source = assessment.transitions.find((item) => item.toLegId === transition?.toLegId);
      if (source?.status === 'Unknown' && !ruleApproval(transitionScope(source))) {
        blocked = 'Transition duration is unknown: ' + source.reasons.join(' '); break;
      }
      const activity = transitionActivity(source?.action);
      const rates = tracker.rates({ activity });
      const budget = tracker.maxSeconds(rates);
      const wanted = Math.min(remaining, transition.remainingSeconds);
      const wait = Math.min(wanted, budget.seconds);
      tracker.charge(rates, activity, wait);
      remaining -= wait; waiting += wait; transition.remainingSeconds -= wait;
      if (budget.limiting && budget.seconds < wanted - executionTolerance.seconds) {
        blocked = tracker.exhausted(budget.limiting, new Date(stepStart + (stepSeconds - remaining) * 1000).toISOString()).message; break;
      }
      if (transition.remainingSeconds > executionTolerance.seconds) break;
      if (source?.action === 'Load rail' && railState) railState = { ...railState, phase: 'Aboard' };
      if (source?.action === 'Unload rail') railState = undefined;
      completedTransitions.push(transition.toLegId);
      transition = undefined;
      continue;
    }
    if (remaining <= executionTolerance.seconds) break;
    // A regional boundary: the campaign engine decides whether the formation may continue into the next region.
    if (options.stopAt !== undefined && d >= options.stopAt - tol) break;
    const pendingTransition = assessment.transitions.find((item) => Math.abs(item.at - d) <= boundaryTolerance && !completedTransitions.includes(item.toLegId));
    if (pendingTransition) {
      if (pendingTransition.status === 'Unknown') {
        const approval = ruleApproval(transitionScope(pendingTransition));
        if (!approval) { blocked = 'Transition duration is unknown: ' + pendingTransition.reasons.join(' '); break; }
        assumptionsUsed.set(transitionScope(pendingTransition), approval);
        notes.push('The transition uses its recorded duration and an approved assumption for the missing time.');
      }
      if (pendingTransition.action === 'Load rail') {
        const railLeg = pendingTransition.toLegId === 'rail:initial-load' ? order.legs.find((item) => item.mode === pendingTransition.toMode) :
          order.legs.find((item) => item.id === pendingTransition.toLegId);
        const trace = railLeg && railTrace(railLeg);
        if (trace) railState = { ...trace, phase: 'Loading' };
      }
      if (pendingTransition.action === 'Unload rail' && railState) railState = { ...railState, phase: 'Unloading' };
      transition = { toLegId: pendingTransition.toLegId, remainingSeconds: pendingTransition.seconds, totalSeconds: pendingTransition.seconds };
      continue;
    }
    if (d >= total - tol) break;
    for (const warning of requiredReviews) if (d >= warning.from! - tol && d < warning.to! - tol) {
      const scope = diagnosticScope(warning), approval = ruleApproval(scope);
      if (!approval) { blocked = 'Review required. ' + warning.message; break; }
      assumptionsUsed.set(scope, approval);
    }
    if (blocked) break;
    const interval = assessment.intervals.find((item) => d >= item.from - tol && d < item.to - tol);
    if (!interval) { blocked = 'No assessment interval covers the current progress.'; break; }
    for (const crossing of assessment.summary.crossings) if (crossing.status === 'Unknown' &&
      Math.abs(crossing.at - d) <= boundaryTolerance) {
      const approval = ruleApproval(crossingScope(crossing));
      if (approval) assumptionsUsed.set(crossingScope(crossing), approval);
    }
    const speed = intervalSpeed(scenario, execution, interval, assessment.speed.dutyCycle, assessment.speed.limitMetersPerHour);
    if ('blocked' in speed) { blocked = speed.blocked; break; }
    if (speed.assumption) assumptionsUsed.set(speed.assumption.kind, speed.assumption);
    const stops = [interval.to, total, ...(options.stopAt !== undefined && options.stopAt > d + tol ? [options.stopAt] : []), ...requiredReviews.filter((item) => item.from! > d + tol).map((item) => item.from!),
      ...assessment.transitions.filter((item) => item.at > d + tol && !completedTransitions.includes(item.toLegId)).map((item) => item.at),
      ...assessment.summary.crossings.filter((item) => item.at > d + tol).map((item) => item.at)];
    const stop = Math.min(...stops);
    const needed = (stop - d) / speed.metersPerHour! * 3600;
    const railLeg = order.legs.find((item) => item.id === interval.legId);
    const isRail = (scenario.movementModes ?? defaultModes).find((item) => item.id === railLeg?.mode)?.infrastructure === 'Railways';
    const trace = isRail && railLeg && railTrace(railLeg, true);
    if (trace) railState = { ...trace, phase: 'Aboard' };
    const rates = tracker.rates({ activity: 'Moving', modeId: interval.mode, railway: isRail, metersPerHour: speed.metersPerHour!, terrain: interval.terrain.dominant });
    const unknownRate = tracker.blocking(rates);
    if (unknownRate) { blocked = unknownRate; break; }
    const planned = needed <= remaining + executionTolerance.seconds ? stop - d : remaining * speed.metersPerHour! / 3600;
    const budget = tracker.maxMetres(rates, speed.metersPerHour!);
    if (budget.limiting && budget.metres < planned - tol) {
      const metres = Math.max(0, budget.metres), seconds = metres / speed.metersPerHour! * 3600;
      tracker.charge(rates, 'Moving', seconds, metres);
      d += metres; remaining = Math.max(0, remaining - seconds); moving += seconds;
      blocked = tracker.exhausted(budget.limiting, new Date(stepStart + (stepSeconds - remaining) * 1000).toISOString()).message;
      break;
    }
    if (needed <= remaining + executionTolerance.seconds) { tracker.charge(rates, 'Moving', needed, stop - d); d = stop; remaining = Math.max(0, remaining - needed); moving += needed; }
    else { tracker.charge(rates, 'Moving', remaining, planned); d += planned; moving += remaining; remaining = 0; }
  }
  d = Math.min(total, d);
  const progress = routeProgress(order, d);
  const consumed = stepSeconds - remaining;
  const atBoundary = consumed >= boundary - executionTolerance.seconds;
  const arrived = progress.arrived && !transition && !blocked &&
    assessment.transitions.every((item) => item.at < total - boundaryTolerance || completedTransitions.includes(item.toLegId)) &&
    assessment.summary.crossings.every((item) => item.at < total - boundaryTolerance || !atBoundary && crossingAllowed(item));
  if (!arrived && !blocked && atBoundary)
    blocked = 'An effective geographical condition changed. Reassess the remaining route before continuing.';
  const position = pointAt(order, d) ?? execution.lastCommittedPosition;
  const naval = subject?.domain === 'naval';
  const follow = naval && execution.headingPolicy === 'Follow route';
  const heading = follow ? (progress.departureBearing ?? progress.arrivalBearing ?? pose?.heading) : pose?.heading;
  const next: MovementExecution = {
    ...execution, distanceMeters: d, elapsedSeconds: execution.elapsedSeconds + consumed,
    conditionClockStart: new Date(stepStart - execution.elapsedSeconds * 1000).toISOString(), movingSeconds: execution.movingSeconds + moving,
    waitingSeconds: execution.waitingSeconds + waiting, transition, completedTransitions, railState,
    lastCommittedPosition: position, lastCommittedHeading: naval ? heading : undefined,
    status: arrived ? 'Completed' : 'Active', completedAt: arrived ? now() : undefined, updatedAt: now(), revision: uid(),
  };
  const guardFingerprint = previewGuard(scenario, execution, env);
  return {
    executionId, orderId: order.id, subjectId: execution.subjectId, requestedSeconds, consumedSeconds: consumed,
    unusedSeconds: requestedSeconds - consumed, movingSeconds: moving, waitingSeconds: waiting,
    fromDistance: execution.distanceMeters, toDistance: d, travelledMeters: d - execution.distanceMeters, remainingMeters: total - d,
    fromPosition: pose?.coordinates ?? execution.lastCommittedPosition, toPosition: position,
    fromHeading: pose?.heading, toHeading: heading, completedLegIds: progress.completedLegIds,
    activeMode: progress.activeLeg?.mode, transition, arrived, blocked,
    participants: subject ? subject.active.map((item) => item.id) : [], passengers: subject ? subject.passive.map((item) => item.id) : [],
    movers: subject?.movers.map((item) => item.id) ?? [],
    assumptions: [...assumptionsUsed.values()], notes: [...new Set(notes)], resources: tracker.summary(),
    warnings: assessment.diagnostics.filter((item) => item.severity !== 'info' && (item.from === undefined || (item.to ?? item.from) >= execution.distanceMeters && item.from <= d)),
    limitations: ['Only configured fuel and supply consumption is charged; ammunition, crews, personnel and equipment are not consumed.', 'Regional campaign clocks do not advance.',
      ...assessment.summary.excludes.filter((item) => !item.startsWith('Fuel'))],
    next, guard: guardFingerprint,
  };
}

function previewGuard(scenario: ExecutionScenario, execution: MovementExecution, env: AssessmentEnvironment) {
  env = executionEnvironment(execution, env, scenario.campaignDate);
  const order = scenario.orders.find((item) => item.id === execution.orderId);
  const subject = describeSubject(scenario.military.records, execution.subjectId);
  const assessment = order && latestAssessment(scenario, order.id);
  return fingerprint([execution.revision, execution.status, order?.revision, subject?.signature, assessment?.fingerprint,
    env.at, order && assessmentDependencies(scenario, order, env, subject), [...heldParticipants(scenario, execution.subjectId)].sort()]);
}

function moveRoot(records: MilitaryRecord[], id: string, coordinates: [number, number], heading: number | undefined) {
  return records.map((record) => {
    if (record.id !== id || !('position' in record)) return record;
    const patch: Record<string, unknown> = { position: { mode: 'independent', coordinates } };
    if (heading !== undefined && (record.kind === 'ship' || record.kind === 'naval')) patch.heading = heading;
    return militaryRecordSchema.parse({ ...record, ...patch, updatedAt: now(), revision: uid(), lastAction: 'reposition' });
  });
}

/** Apply a checked preview to the military records (pose and consumed inventories) and execution list without any further validation. */
export function applyPreview(scenario: Pick<ExecutionScenario, 'military' | 'executions'>, preview: ExecutionPreview) {
  const next = preview.next;
  const moved = preview.travelledMeters > 0 || next.lastCommittedHeading !== undefined
    ? moveRoot(scenario.military.records, next.subjectId, next.lastCommittedPosition, next.lastCommittedHeading) : scenario.military.records;
  const records = applyConsumption(moved, preview.resources, scenario.military.settings);
  return { records, executions: scenario.executions.map((item) => item.id === next.id ? next : item) };
}

/**
 * Apply a preview. Rejects a preview created against a different scenario state. Only the movement root and the execution
 * record change; physically attached descendants follow through the pose resolver. Consumed inventories change with it; the campaign date does not.
 */
export function commitAdvance(scenario: ExecutionScenario, preview: ExecutionPreview, env: AssessmentEnvironment) {
  const execution = scenario.executions.find((item) => item.id === preview.executionId);
  if (!execution) throw Error('The execution is unavailable.');
  assertExecutionConsistency(scenario.military, scenario.executions);
  if (previewGuard(scenario, execution, env) !== preview.guard) throw Error('The scenario changed after this preview. Refresh the preview.');
  if (preview.blocked && preview.travelledMeters <= 0 && preview.consumedSeconds <= 0) throw Error('Nothing to commit: ' + preview.blocked);
  const checked = previewAdvance(scenario, execution.id, preview.requestedSeconds, env);
  if (Math.abs(checked.toDistance - preview.toDistance) > executionTolerance.metres ||
      Math.abs(checked.consumedSeconds - preview.consumedSeconds) > executionTolerance.seconds)
    throw Error('The proposed progress no longer matches the current route. Refresh the preview.');
  preview = checked;
  const order = scenario.orders.find((item) => item.id === execution.orderId)!;
  const next = preview.next;
  const { records } = applyPreview(scenario, preview);
  const root = records.find((item) => item.id === execution.subjectId)!;
  const type: EventKind = next.status === 'Completed' ? 'Execution completed' : 'Execution advanced';
  const codes: EventKind[] = [type, ...(preview.resources.entries.some((item) => item.used > 0) ? ['Resource consumption' as const] : []),
    ...(preview.resources.limit ? ['Resource exhaustion' as const] : [])];
  const journal = event(scenario, type, type + ' · ' + order.name + ' · ' + (preview.travelledMeters / 1000).toFixed(2) + ' km in ' +
    (preview.consumedSeconds / 3600).toFixed(2) + ' h', [
    { recordId: root.id, name: root.name, fields: { position: { before: preview.fromPosition, after: next.lastCommittedPosition },
      ...(next.lastCommittedHeading !== undefined ? { heading: { before: preview.fromHeading, after: next.lastCommittedHeading } } : {}) } },
    { ...executionChange(execution, next), fields: { ...executionChange(execution, next).fields,
      requestedSeconds: { after: preview.requestedSeconds }, consumedSeconds: { after: preview.consumedSeconds },
      rules: { after: execution.dependencies.rules }, assumptions: { after: preview.assumptions } } },
    ...consumptionChanges(preview.resources),
  ], preview.assumptions.map((item) => item.kind + ': ' + item.reason).join(' ') || undefined, codes);
  return { records, executions: scenario.executions.map((item) => item.id === next.id ? next : item), event: journal, execution: next };
}

function transitionStatus(scenario: ExecutionScenario, executionId: string, to: MovementExecution['status'], allowed: MovementExecution['status'][],
  type: EventKind, env?: AssessmentEnvironment, reason?: string) {
  const execution = scenario.executions.find((item) => item.id === executionId);
  if (!execution || !allowed.includes(execution.status)) throw Error('This execution cannot be ' + to.toLowerCase() + ' from its current state.');
  if (env && to === 'Active') {
    assertExecutionConsistency(scenario.military, scenario.executions);
    const review = executionReview(scenario, execution, env);
    if (review.length) throw Error('Review before resuming: ' + review.map((item) => item.message).join(' '));
  }
  const next = { ...execution, status: to, updatedAt: now(), revision: uid() };
  return { executions: scenario.executions.map((item) => item.id === executionId ? next : item), execution: next,
    event: event(scenario, type, type + ' · ' + (scenario.orders.find((item) => item.id === execution.orderId)?.name ?? execution.orderId),
      [executionChange(execution, next)], reason) };
}
export const pauseExecution = (scenario: ExecutionScenario, id: string, reason?: string) =>
  transitionStatus(scenario, id, 'Paused', ['Active'], 'Execution paused', undefined, reason);
export const resumeExecution = (scenario: ExecutionScenario, id: string, env: AssessmentEnvironment) =>
  transitionStatus(scenario, id, 'Active', ['Paused'], 'Execution resumed', env);
export const cancelExecution = (scenario: ExecutionScenario, id: string, reason?: string) =>
  transitionStatus(scenario, id, 'Cancelled', ['Active', 'Paused'], 'Execution cancelled', undefined, reason);

const intervalScope = (item: RouteAssessment['intervals'][number]) => fingerprint(['interval', item.legId, item.from, item.to, item.reasons, item.limitingEntityId]);
const crossingScope = (item: RouteAssessment['summary']['crossings'][number]) => fingerprint(['crossing', item.legId, item.at, item.structureId ?? item.featureId, item.reason]);
const diagnosticScope = (item: RouteAssessment['diagnostics'][number]) => fingerprint([item.code, item.featureId, item.legId, item.from, item.to, item.evidence]);
const transitionScope = (item: RouteAssessment['transitions'][number]) => fingerprint(['transition', item.toLegId, item.at, item.seconds, item.reasons]);

export function assumptionTargets(assessment: RouteAssessment | undefined, kind: Assumption['kind'], from: number) {
  if (!assessment) return [];
  if (kind === 'Provisional speed for unknown intervals') return assessment.intervals.filter((item) => item.status === 'Unknown' && item.to > from)
    .map((item) => ({ id: intervalScope(item), label: (item.from / 1000).toFixed(2) + '–' + (item.to / 1000).toFixed(2) + ' km · ' + item.reasons.join(' ') }));
  if (kind === 'Accept rule warnings') return [
    ...assessment.diagnostics.filter((item) => item.reviewRequired && (item.to ?? -1) >= from)
      .map((item) => ({ id: diagnosticScope(item), label: (item.from! / 1000).toFixed(2) + ' km · ' + item.message })),
    ...assessment.summary.crossings.filter((item) => item.status === 'Unknown' && item.at >= from - boundaryTolerance)
      .map((item) => ({ id: crossingScope(item), label: item.name + ' · ' + (item.at / 1000).toFixed(2) + ' km' })),
    ...assessment.transitions.filter((item) => item.status === 'Unknown' && item.at >= from - boundaryTolerance)
      .map((item) => ({ id: transitionScope(item), label: (item.action ?? item.toMode) + ' · ' + (item.at / 1000).toFixed(2) + ' km' })),
  ];
  return [];
}

function scopeAssumption(assessment: RouteAssessment, assumption: Omit<Assumption, 'at' | 'actor'>, from: number): Assumption {
  checkAssumption(assumption);
  const targets = assumptionTargets(assessment, assumption.kind, from).map((item) => item.id);
  if (assumption.kind === 'Accept rule warnings' && !assumption.scopes?.length && targets.length > 1)
    throw Error('Select the finding covered by this approval.');
  const scopes = [...new Set(assumption.scopes?.length ? assumption.scopes : targets)];
  if (!scopes.length || scopes.some((item) => !targets.includes(item))) throw Error('Select a current unknown condition for this assumption.');
  return { ...assumption, scopes, actor, at: now(), conditionFingerprint: fingerprint(assessment.dependencies) };
}

function scopedApproval(execution: MovementExecution, kind: Assumption['kind'], scope: string) {
  const current = fingerprint(execution.dependencies);
  return [...execution.assumptions].reverse().find((item) => item.kind === kind && item.conditionFingerprint === current && item.scopes?.includes(scope));
}

function checkAssumption(assumption: Omit<Assumption, 'at' | 'actor'>) {
  if (!assumption.reason.trim()) throw Error('Record a reason for the assumption.');
  if (assumption.kind === 'Speed override' || assumption.kind === 'Requested naval speed')
    throw Error('Change the requested speed or governing rule and reassess before continuing.');
  if (assumption.kind === 'Provisional speed for unknown intervals' && !(assumption.metersPerHour! > 0 && Number.isFinite(assumption.metersPerHour)))
    throw Error('Enter a positive speed.');
}

/** Approve an assumption for an open execution. Recorded in the execution and the journal. */
export function approveAssumption(scenario: ExecutionScenario, id: string, assumption: Omit<Assumption, 'at' | 'actor'>) {
  const execution = scenario.executions.find((item) => item.id === id);
  if (!execution || !openExecution(execution.status)) throw Error('Choose an active or paused execution.');
  const assessment = latestAssessment(scenario, execution.orderId);
  if (!assessment || assessment.fingerprint !== fingerprint(execution.dependencies)) throw Error('Reassess and reconcile the execution before approving an assumption.');
  const next = { ...execution, assumptions: [...execution.assumptions, scopeAssumption(assessment, assumption, execution.distanceMeters)], updatedAt: now(), revision: uid() };
  return { executions: scenario.executions.map((item) => item.id === id ? next : item), execution: next,
    event: event(scenario, 'Assumption approved', 'Assumption approved · ' + assumption.kind, [executionChange(execution, next)], assumption.reason) };
}

/**
 * Reconcile an execution needing review. 'accept' adopts the current dependencies after reassessment (position must
 * match); 'restore' returns the subject to its last committed route position; 'terminate' cancels; 'replan' cancels and
 * drafts a new order from the corrected position through the remaining waypoints. Progress is never inferred from a
 * corrected position.
 */
export function reconcileExecution(scenario: ExecutionScenario, id: string, action: 'accept' | 'restore' | 'terminate' | 'replan',
  env: AssessmentEnvironment, reason: string) {
  const execution = scenario.executions.find((item) => item.id === id);
  if (!execution || !openExecution(execution.status)) throw Error('Choose an active or paused execution.');
  if (!reason.trim()) throw Error('Record a reconciliation reason.');
  const order = scenario.orders.find((item) => item.id === execution.orderId);
  env = executionEnvironment(execution, env, scenario.campaignDate);
  const review = executionReview(scenario, execution, env);
  const time = now();
  let records = scenario.military.records, orders = scenario.orders, next: MovementExecution = { ...execution, updatedAt: time, revision: uid() };
  const changes: JournalEvent['changes'] = [];
  if (action === 'accept') {
    const conflict = review.find((item) => item.kind === 'conflict');
    if (conflict) throw Error(conflict.message);
    if (!order || review.some((item) => item.kind === 'order' || item.kind === 'position'))
      throw Error('Position or order changes cannot be accepted; restore, terminate or replan instead.');
    const assessment = latestAssessment(scenario, order.id);
    if (!assessment || assessmentState(scenario, order, assessment, env).state !== 'Current') throw Error('Reassess the route before accepting changed dependencies.');
    const subject = describeSubject(scenario.military.records, execution.subjectId);
    if (!subject?.independent || !subject.pose) throw Error('Reconciliation requires an independent movement root.');
    const faults = validateOrder(scenario, order, false).filter((item) => item.severity === 'error' &&
      !['stale-subject', 'snapshot-participants'].includes(item.code) &&
      (!item.legId || routeMetrics(order).legs.some((leg) => leg.leg.id === item.legId && leg.start + leg.length >= execution.distanceMeters)));
    if (faults.length) throw Error(faults.map((item) => item.message).join(' '));
    const planned = pointAt(order, execution.distanceMeters);
    if (!planned || metresBetween(planned, subject.pose.coordinates) > executionTolerance.positionMetres)
      throw Error('The committed position does not match the recorded route progress.');
    if (assessment.diagnostics.some(({ severity, from, to }) => severity === 'error' &&
      (from === undefined || (to ?? from) >= execution.distanceMeters)))
      throw Error('Resolve blocking restrictions on the remaining route before accepting the assessment.');
    if (next.transition) {
      const current = assessment.transitions.find((item) => item.toLegId === next.transition?.toLegId);
      if (!current) throw Error('The active transportation transition changed. Terminate or replan from the committed position.');
      const spent = (next.transition.totalSeconds ?? current.seconds) - next.transition.remainingSeconds;
      next.transition = { toLegId: current.toLegId, totalSeconds: current.seconds, remainingSeconds: Math.max(0, current.seconds - Math.max(0, spent)) };
    }
    next = { ...next, dependencies: assessment.dependencies, structureSignature: subject.structureSignature,
      participantIds: [...subject.active, ...subject.passive].map((item) => item.id), review: undefined };
  } else if (action === 'restore') {
    const subject = describeSubject(records, execution.subjectId);
    if (!subject?.independent || !subject.pose) throw Error('Restore requires an independent movement root.');
    const before = subject.pose;
    records = moveRoot(records, execution.subjectId, execution.lastCommittedPosition, execution.lastCommittedHeading);
    changes.push({ recordId: execution.subjectId, name: 'Movement root', fields: { position: { before: before?.coordinates, after: execution.lastCommittedPosition } } });
  } else {
    next = { ...next, status: 'Cancelled' };
    if (action === 'replan' && order) {
      const { pose } = rootPose(scenario, execution.subjectId);
      const progress = routeProgress(order, execution.distanceMeters);
      const activeIndex = progress.activeLegIndex ?? order.legs.length;
      const remainingPoints = order.waypoints.slice(activeIndex + 1);
      const draft = newOrder(scenario, execution.subjectId);
      const mode = progress.activeLeg?.mode ?? order.legs.at(-1)?.mode ?? '';
      const replanned = editWaypoints({ ...draft, name: (order.name + ' (replanned)').slice(0, 240), notes: 'Replanned from corrected position: ' + reason },
        [draft.waypoints[0], ...remainingPoints.map((item) => ({ ...item, id: uid(), infrastructure: undefined }))], mode);
      if (pose) orders = [...orders, replanned];
      changes.push({ recordId: replanned.id, name: replanned.name, fields: { status: { after: 'Draft' } } });
    }
  }
  const executions = scenario.executions.map((item) => item.id === id ? next : item);
  if (openExecution(next.status)) assertExecutionConsistency({ ...scenario.military, records }, executions);
  changes.unshift(executionChange(execution, next));
  return { records, orders, execution: next, executions,
    event: event(scenario, 'Execution reconciled', 'Execution reconciled (' + action + ')', changes, reason) };
}

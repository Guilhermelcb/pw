import type { Scenario } from '../model.js';
import { administrativeEvent, type EventKind, type JournalEvent } from '../military/journal.js';
import { militaryRecordSchema, type MilitaryRecord } from '../military/schema.js';
import { fingerprint } from '../hash.js';
import { assessmentDependencies, assessmentState, nextEffectiveBoundary, type AssessmentEnvironment, type AssessmentScenario } from '../terrain/analysis.js';
import { metresBetween, pointAt, routeMetrics, routeProgress, boundaryTolerance } from './geometry.js';
import { editWaypoints, heldParticipants, newOrder, openExecution, reviewState } from './orders.js';
import type { Assumption, MovementExecution, RouteAssessment } from './records.js';
import type { MovementOrder } from './schema.js';
import { describeSubject } from './subjects.js';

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
  const terrain = assessmentState(scenario, order, assessment, effective);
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
  const reasons: { kind: 'order' | 'subject' | 'position' | 'dependencies' | 'participants'; message: string }[] = [];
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
    const changed = (Object.keys(current) as (keyof typeof current)[]).filter((key) => key !== 'subject' && current[key] !== execution.dependencies[key]);
    if (changed.length) reasons.push({ kind: 'dependencies', message: 'Dependencies changed: ' + changed.join(', ') + '. Reassess the remaining route.' });
  }
  return reasons;
}

function event(scenario: ExecutionScenario, type: EventKind, summary: string, changes: JournalEvent['changes'], reason?: string) {
  return administrativeEvent({ scenarioId: scenario.id, campaignDate: scenario.campaignDate }, type, summary, changes, reason);
}
const executionChange = (before: MovementExecution | undefined, after: MovementExecution) => {
  const fields: Record<string, { before?: unknown; after?: unknown }> = {};
  for (const key of ['status', 'distanceMeters', 'elapsedSeconds', 'movingSeconds', 'waitingSeconds', 'transition', 'lastCommittedPosition',
    'lastCommittedHeading', 'assumptions', 'dependencies', 'review'] as const)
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
  const held = heldParticipants(scenario, order.subjectId, order.snapshot?.participantIds);
  for (const other of scenario.executions) {
    if (!openExecution(other.status)) continue;
    const theirs = heldParticipants(scenario, other.subjectId, other.participantIds);
    if ([...held].some((id) => theirs.has(id))) throw Error('A participant is already part of another active or paused execution.');
  }
  const assessment = latestAssessment(scenario, order.id)!;
  const time = now();
  for (const assumption of options.assumptions ?? []) checkAssumption(assumption);
  const execution: MovementExecution = {
    id: uid(), scenarioId: scenario.id, orderId, orderRevision: order.revision, subjectId: order.subjectId, status: 'Active',
    distanceMeters: 0, elapsedSeconds: 0, conditionClockStart: new Date(Math.max(Date.parse(env.at ?? scenario.campaignDate), Date.parse(assessment.effectiveAt ?? scenario.campaignDate))).toISOString(), movingSeconds: 0, waitingSeconds: 0, completedTransitions: [],
    lastCommittedPosition: pose.coordinates, lastCommittedHeading: subject.domain === 'naval' ? pose.heading : undefined,
    headingPolicy: options.headingPolicy ?? scenario.mobility.rules.navalHeadingPolicy,
    assumptions: (options.assumptions ?? []).map((item) => ({ ...item, actor, at: time, conditionFingerprint: fingerprint(assessment.dependencies) })),
    dependencies: assessment.dependencies, structureSignature: subject.structureSignature,
    participantIds: [...subject.active, ...subject.passive].map((item) => item.id),
    createdAt: time, updatedAt: time, revision: uid(),
  };
  return { execution, event: event(scenario, 'Execution started', 'Execution started · ' + order.name, [executionChange(undefined, execution)],
    execution.assumptions.map((item) => item.kind + ': ' + item.reason).join(' ') || undefined) };
}

/** Speed for one interval under the policy and the execution's approved assumptions. */
function intervalSpeed(scenario: ExecutionScenario, execution: MovementExecution, interval: RouteAssessment['intervals'][number], duty?: number, limit?: number) {

  const policy = scenario.mobility.rules.policy;
  const factor = duty ?? 1;
  if (interval.status === 'Impassable') return { blocked: 'Impassable: ' + (interval.reasons.join(' ') || 'blocking terrain.') };
  if (limit !== undefined && limit <= 0) return { blocked: 'The configured movement limit is zero.' };
  if (interval.status === 'Passable') return { metersPerHour: interval.metersPerHour! * factor };
  const provisional = [...execution.assumptions].reverse().find((item) => item.kind === 'Provisional speed for unknown intervals' && item.conditionFingerprint === fingerprint(execution.dependencies));
  if (policy === 'Strict') return { blocked: 'Unknown terrain or movement characteristics under the strict policy: ' + interval.reasons.join(' ') };
  if (!provisional?.metersPerHour) return { blocked: 'Unknown terrain or movement characteristics. Approve a provisional speed to continue: ' + interval.reasons.join(' ') };
  return { metersPerHour: Math.min(provisional.metersPerHour, limit ?? Infinity) * factor, assumption: provisional };
}

export type ExecutionPreview = ReturnType<typeof previewAdvance>;
/**
 * Deterministically advance an execution by a requested duration without changing any state. Position derives from the
 * cumulative route distance; ten one-hour advances equal one ten-hour advance within the documented tolerances.
 */
export function previewAdvance(scenario: ExecutionScenario, executionId: string, requestedSeconds: number, env: AssessmentEnvironment) {
  const execution = scenario.executions.find((item) => item.id === executionId);
  if (!execution) throw Error('The execution is unavailable.');
  if (execution.status !== 'Active') throw Error(execution.status === 'Paused' ? 'Resume the execution before advancing it.' : 'The execution has ended.');
  if (!(requestedSeconds > 0) || !Number.isFinite(requestedSeconds)) throw Error('Enter a positive duration.');
  env = executionEnvironment(execution, env, scenario.campaignDate);
  const review = executionReview(scenario, execution, env);
  if (review.length) throw Error('The execution requires review: ' + review.map((item) => item.message).join(' '));
  const order = scenario.orders.find((item) => item.id === execution.orderId)!;
  const assessment = latestAssessment(scenario, order.id);
  if (!assessment || assessmentState(scenario, order, assessment, env).state !== 'Current') throw Error('Reassess the route before advancing.');
  const { subject, pose } = rootPose(scenario, execution.subjectId);
  const total = routeMetrics(order).metres;
  const tol = executionTolerance.metres;
  const assumptionsUsed = new Map<string, Assumption>();
  const notes: string[] = [];
  const stepStart = Date.parse(env.at ?? scenario.campaignDate);
  const scheduledBoundary = nextEffectiveBoundary(scenario, order, new Date(stepStart).toISOString());
  const boundary = scheduledBoundary ? (Date.parse(scheduledBoundary) - stepStart) / 1000 : Infinity;
  const stepSeconds = Math.min(requestedSeconds, boundary);
  let d = execution.distanceMeters, remaining = stepSeconds, moving = 0, waiting = 0;
  let transition = execution.transition ? { ...execution.transition } : undefined;
  const completedTransitions = [...execution.completedTransitions];
  let blocked: string | undefined;
  const acceptWarnings = execution.assumptions.some((item) => item.kind === 'Accept rule warnings' && item.conditionFingerprint === fingerprint(execution.dependencies));
  const crossingAllowed = (status: string) => status === 'Passable' || (status === 'Unknown' && scenario.mobility.rules.policy !== 'Strict' && acceptWarnings);
  const guard = assessment.intervals.length + assessment.transitions.length + assessment.summary.crossings.length * 2 + 16;
  for (let iteration = 0; iteration <= guard && !blocked; iteration++) {
    if (iteration === guard) { blocked = 'Execution stopped: iteration limit reached.'; break; }
    if (transition) {
      const wait = Math.min(remaining, transition.remainingSeconds);
      remaining -= wait; waiting += wait; transition.remainingSeconds -= wait;
      if (transition.remainingSeconds > executionTolerance.seconds) break;
      completedTransitions.push(transition.toLegId);
      transition = undefined;
      continue;
    }
    if (d >= total - tol || remaining <= executionTolerance.seconds) break;
    const pendingTransition = assessment.transitions.find((item) => Math.abs(item.at - d) <= boundaryTolerance && !completedTransitions.includes(item.toLegId));
    if (pendingTransition) {
      if (pendingTransition.status === 'Unknown' && !(scenario.mobility.rules.policy !== 'Strict' && acceptWarnings)) {
        blocked = 'Transition duration is unknown: ' + pendingTransition.reasons.join(' '); break;
      }
      if (pendingTransition.status === 'Unknown') notes.push('Unconfigured transition duration treated as zero under an approved warning assumption.');
      transition = { toLegId: pendingTransition.toLegId, remainingSeconds: pendingTransition.seconds };
      continue;
    }
    const gate = assessment.summary.crossings.find((item) => Math.abs(item.at - d) <= boundaryTolerance && !crossingAllowed(item.status));
    if (gate) { blocked = gate.name + ': ' + gate.reason; break; }
    const interval = assessment.intervals.find((item) => d >= item.from - tol && d < item.to - tol);
    if (!interval) { blocked = 'No assessment interval covers the current progress.'; break; }
    const speed = intervalSpeed(scenario, execution, interval, assessment.speed.dutyCycle, assessment.speed.limitMetersPerHour);
    if ('blocked' in speed) { blocked = speed.blocked; break; }
    if (speed.assumption) assumptionsUsed.set(speed.assumption.kind, speed.assumption);
    const stops = [interval.to, total,
      ...assessment.transitions.filter((item) => item.at > d + tol && !completedTransitions.includes(item.toLegId)).map((item) => item.at),
      ...assessment.summary.crossings.filter((item) => item.at > d + tol && !crossingAllowed(item.status)).map((item) => item.at)];
    const stop = Math.min(...stops);
    const needed = (stop - d) / speed.metersPerHour! * 3600;
    if (needed <= remaining + executionTolerance.seconds) { d = stop; remaining = Math.max(0, remaining - needed); moving += needed; }
    else { d += remaining * speed.metersPerHour! / 3600; moving += remaining; remaining = 0; }
  }
  d = Math.min(total, d);
  const progress = routeProgress(order, d);
  const arrived = progress.arrived && !transition;
  const consumed = stepSeconds - remaining;
  if (!arrived && !blocked && consumed >= boundary - executionTolerance.seconds)
    blocked = 'An effective geographical condition changed. Reassess the remaining route before continuing.';
  const position = pointAt(order, d) ?? execution.lastCommittedPosition;
  const naval = subject?.domain === 'naval';
  const follow = naval && execution.headingPolicy === 'Follow route';
  const heading = follow ? (progress.departureBearing ?? progress.arrivalBearing ?? pose?.heading) : pose?.heading;
  const next: MovementExecution = {
    ...execution, distanceMeters: d, elapsedSeconds: execution.elapsedSeconds + consumed,
    conditionClockStart: new Date(stepStart - execution.elapsedSeconds * 1000).toISOString(), movingSeconds: execution.movingSeconds + moving,
    waitingSeconds: execution.waitingSeconds + waiting, transition, completedTransitions,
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
    assumptions: [...assumptionsUsed.values()], notes: [...new Set(notes)],
    warnings: assessment.diagnostics.filter((item) => item.severity !== 'info' && (item.from === undefined || (item.to ?? item.from) >= execution.distanceMeters && item.from <= d)),
    limitations: ['Fuel, ammunition, supplies, crews, personnel and equipment are not consumed.', 'The campaign date does not advance.',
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

/**
 * Apply a preview. Rejects a preview created against a different scenario state. Only the movement root and the execution
 * record change; physically attached descendants follow through the pose resolver. Resources and campaign date are unchanged.
 */
export function commitAdvance(scenario: ExecutionScenario, preview: ExecutionPreview, env: AssessmentEnvironment) {
  const execution = scenario.executions.find((item) => item.id === preview.executionId);
  if (!execution) throw Error('The execution is unavailable.');
  if (previewGuard(scenario, execution, env) !== preview.guard) throw Error('The scenario changed after this preview. Refresh the preview.');
  if (preview.blocked && preview.travelledMeters <= 0 && preview.consumedSeconds <= 0) throw Error('Nothing to commit: ' + preview.blocked);
  const order = scenario.orders.find((item) => item.id === execution.orderId)!;
  const next = preview.next;
  const records = moveRoot(scenario.military.records, execution.subjectId, next.lastCommittedPosition, next.lastCommittedHeading);
  const root = records.find((item) => item.id === execution.subjectId)!;
  const type: EventKind = next.status === 'Completed' ? 'Execution completed' : 'Execution advanced';
  const journal = event(scenario, type, type + ' · ' + order.name + ' · ' + (preview.travelledMeters / 1000).toFixed(2) + ' km in ' +
    (preview.consumedSeconds / 3600).toFixed(2) + ' h', [
    { recordId: root.id, name: root.name, fields: { position: { before: preview.fromPosition, after: next.lastCommittedPosition },
      ...(next.lastCommittedHeading !== undefined ? { heading: { before: preview.fromHeading, after: next.lastCommittedHeading } } : {}) } },
    { ...executionChange(execution, next), fields: { ...executionChange(execution, next).fields,
      requestedSeconds: { after: preview.requestedSeconds }, consumedSeconds: { after: preview.consumedSeconds },
      rules: { after: execution.dependencies.rules }, assumptions: { after: preview.assumptions } } },
  ], preview.assumptions.map((item) => item.kind + ': ' + item.reason).join(' ') || undefined);
  return { records, executions: scenario.executions.map((item) => item.id === next.id ? next : item), event: journal, execution: next };
}

function transitionStatus(scenario: ExecutionScenario, executionId: string, to: MovementExecution['status'], allowed: MovementExecution['status'][],
  type: EventKind, env?: AssessmentEnvironment, reason?: string) {
  const execution = scenario.executions.find((item) => item.id === executionId);
  if (!execution || !allowed.includes(execution.status)) throw Error('This execution cannot be ' + to.toLowerCase() + ' from its current state.');
  if (env && to === 'Active') {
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
  checkAssumption(assumption);
  const next = { ...execution, assumptions: [...execution.assumptions, { ...assumption, actor, at: now(), conditionFingerprint: fingerprint(execution.dependencies) }], updatedAt: now(), revision: uid() };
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
    if (!order || review.some((item) => item.kind === 'order' || item.kind === 'position'))
      throw Error('Position or order changes cannot be accepted; restore, terminate or replan instead.');
    const assessment = latestAssessment(scenario, order.id);
    if (!assessment || assessmentState(scenario, order, assessment, env).state !== 'Current') throw Error('Reassess the route before accepting changed dependencies.');
    const subject = describeSubject(scenario.military.records, execution.subjectId)!;
    next = { ...next, dependencies: assessment.dependencies, structureSignature: subject.structureSignature,
      participantIds: [...subject.active, ...subject.passive].map((item) => item.id), review: undefined };
  } else if (action === 'restore') {
    const before = describeSubject(records, execution.subjectId)?.pose;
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
  changes.unshift(executionChange(execution, next));
  return { records, orders, execution: next, executions: scenario.executions.map((item) => item.id === id ? next : item),
    event: event(scenario, 'Execution reconciled', 'Execution reconciled (' + action + ')', changes, reason) };
}

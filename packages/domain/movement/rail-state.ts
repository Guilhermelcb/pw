import type { Scenario } from '../model.js';
import { metresBetween } from './geometry.js';
import type { MovementOrder } from './schema.js';
import { describeSubject } from './subjects.js';
import type { MovementExecution } from './records.js';

export function railEntry(scenario: Pick<Scenario, 'military'> & Partial<Pick<Scenario, 'executions'>>, order: MovementOrder): MovementExecution['railEntry'] {
  const lineage = (scenario.executions ?? []).filter((item) => item.subjectId === order.subjectId);
  const latest = lineage.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))[0];
  if (latest?.orderId === order.id && ['Active', 'Paused'].includes(latest.status)) return latest.railEntry;
  if (!latest?.railState || latest.railState.phase === 'Loading' || !order.waypoints[0] ||
    metresBetween(latest.lastCommittedPosition, order.waypoints[0].coordinates) > 1) return undefined;
  const subject = describeSubject(scenario.military.records, order.subjectId);
  const cohort = [...subject?.active ?? [], ...subject?.passive ?? []].map((item) => item.id).sort();
  const changedParticipants = JSON.stringify(cohort) !== JSON.stringify([...latest.participantIds].sort());
  return { executionId: latest.id, featureId: latest.railState.featureId, component: latest.railState.component,
    changedParticipants: changedParticipants || undefined };
}

export function railTrace(leg: MovementOrder['legs'][number], ending = false) {
  const reference = ending ? leg.trace?.end : leg.trace?.start;
  return reference ? { featureId: reference.featureId, component: reference.component } : undefined;
}

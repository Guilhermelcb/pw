import type { Scenario } from '../model.js';
import { interpolate, metresBetween } from './geometry.js';
import type { MovementOrder } from './schema.js';
import { describeSubject } from './subjects.js';
import type { MovementExecution } from './records.js';

export function railEntry(scenario: Pick<Scenario, 'military'> & Partial<Pick<Scenario, 'executions'>>, order: MovementOrder): MovementExecution['railEntry'] {
  const lineage = (scenario.executions ?? []).filter((item) => item.subjectId === order.subjectId);
  const latest = lineage.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))[0];
  if (latest?.orderId === order.id && ['Active', 'Paused'].includes(latest.status)) return latest.railEntry;
  if (!latest?.railState || !order.waypoints[0] ||
    metresBetween(latest.lastCommittedPosition, order.waypoints[0].coordinates) > 1) return undefined;
  const subject = describeSubject(scenario.military.records, order.subjectId);
  const cohort = [...subject?.active ?? [], ...subject?.passive ?? []].map((item) => item.id).sort();
  const changedParticipants = JSON.stringify(cohort) !== JSON.stringify([...latest.participantIds].sort());
  // An interrupted loading or unloading keeps its phase and the time it still needs.
  const phase = latest.railState.phase, interrupted = phase !== 'Aboard' && latest.transition ? latest.transition.remainingSeconds : undefined;
  return { executionId: latest.id, featureId: latest.railState.featureId, component: latest.railState.component,
    changedParticipants: changedParticipants || undefined, ...(phase !== 'Aboard' ? { phase, remainingSeconds: interrupted } : {}) };
}

export function railTrace(leg: MovementOrder['legs'][number], ending = false) {
  const reference = ending ? leg.trace?.end : leg.trace?.start;
  return reference ? { featureId: reference.featureId, component: reference.component } : undefined;
}

/** Whether two railway components meet at a point (both pass within `tolerance` metres), so a train can continue. */
export function railConnected(components: ReadonlyMap<string, { points: [number, number][] }>, a: { featureId: string; component: number },
  b: { featureId: string; component: number }, point: [number, number], tolerance = 1) {
  if (a.featureId === b.featureId && a.component === b.component) return true;
  const near = (ref: { featureId: string; component: number }) => {
    const component = components.get(JSON.stringify([ref.featureId, ref.component]));
    if (!component) return false;
    for (let i = 0; i < component.points.length; i++) {
      if (metresBetween(component.points[i], point) <= tolerance) return true;
      const next = component.points[i + 1];
      if (!next) break;
      const length = metresBetween(component.points[i], next);
      if (!length) continue;
      const fraction = Math.max(0, Math.min(1, metresBetween(component.points[i], point) / length));
      if (metresBetween(interpolate(component.points[i], next, fraction), point) <= tolerance) return true;
    }
    return false;
  };
  return near(a) && near(b);
}

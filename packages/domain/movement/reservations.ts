import type { Military } from '../military/schema.js';
import { isEntity } from '../military/schema.js';
import { organizationIndex, descendants } from '../military/organization.js';
import type { MovementExecution } from './records.js';

type Reservation = Pick<MovementExecution, 'id' | 'orderId' | 'subjectId' | 'participantIds' | 'status'>;
export const openReservation = (item: Reservation) => item.status === 'Active' || item.status === 'Paused';

/** An open execution holds its committed reservation and all current physical and hosted followers. */
export function executionReservations(military: Military, executions: readonly Reservation[]) {
  const { physical, byId } = organizationIndex(military.records);
  const holderById = new Map<string, Reservation>();
  const conflicts: { id: string; entity: string; first: string; second: string }[] = [];
  for (const execution of executions.filter(openReservation)) {
    const held = new Set([execution.subjectId, ...execution.participantIds,
      ...descendants(execution.subjectId, physical).filter(isEntity).map((item) => item.id)]);
    for (const id of held) {
      const prior = holderById.get(id);
      if (prior && prior.id !== execution.id) conflicts.push({
        id, entity: byId.get(id)?.name ?? id, first: prior.id, second: execution.id,
      });
      else holderById.set(id, execution);
    }
  }
  return conflicts;
}

export function assertExecutionConsistency(military: Military, executions: readonly Reservation[]) {
  const [conflict] = executionReservations(military, executions);
  if (conflict) throw Error(conflict.entity + ' is already part of another active or paused execution. Resolve the earlier reservation first.');
}

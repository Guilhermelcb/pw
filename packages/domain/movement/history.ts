import { administrativeEvent, type EventKind } from '../military/journal.js';
import type { Scenario } from '../model.js';
import type { MovementOrder } from './schema.js';

export function orderEvent(scenario: Scenario, before?: MovementOrder, after?: MovementOrder, type?: EventKind) {
  const order = after ?? before!;
  const codes: EventKind[] = [];
  if (!before) codes.push('Order created');
  else if (!after) codes.push('Order deleted');
  else {
    if (after.status === 'Cancelled' && before.status !== 'Cancelled') codes.push('Order cancelled');
    if (after.status === 'Ready') codes.push('Route validated', 'Order prepared');
    if (after.legs.some((leg, i) => before.legs[i]?.mode !== leg.mode)) codes.push('Transportation mode changed');
    if (!codes.length || JSON.stringify(before.waypoints) !== JSON.stringify(after.waypoints)) codes.push('Route modified');
  }
  const action = type ?? codes[0];
  const fields: Record<string, { before?: unknown; after?: unknown }> = {};
  for (const key of Object.keys(order) as (keyof MovementOrder)[]) {
    if (key === 'revision' || key === 'updatedAt') continue;
    if (JSON.stringify(before?.[key]) !== JSON.stringify(after?.[key])) fields[key] = { before: before?.[key], after: after?.[key] };
  }
  return administrativeEvent({ scenarioId: scenario.id, campaignDate: scenario.campaignDate }, action,
    action + ' · ' + order.name, [{ recordId: order.id, name: order.name, fields }], order.acknowledgement, codes);
}

export function branchScenario(scenario: Scenario, name: string, type: 'Duplicated' | 'Imported'): Scenario {
  const time = new Date().toISOString();
  const id = crypto.randomUUID();
  const provenance = { type, parentScenarioId: scenario.id, sourceRevision: scenario.updatedAt };
  const event = administrativeEvent({ scenarioId: id, campaignDate: scenario.campaignDate }, 'Scenario branch',
    type + ' scenario · ' + scenario.name, [{ recordId: id, name, fields: { provenance: { after: provenance } } }]);
  return { ...structuredClone(scenario), id, name, provenance, createdAt: time, updatedAt: time,
    orders: scenario.orders.map((order) => ({ ...structuredClone(order), scenarioId: id })),
    executions: scenario.executions.map((execution) => ({ ...structuredClone(execution), scenarioId: id })),
    journal: [...scenario.journal, event] };
}

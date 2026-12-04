import { recordMetadata, type Military, type MilitaryEntity } from '../military/schema.js';
import { installRecord } from '../military/operations.js';
import { describeSubject } from '../movement/subjects.js';
import { KNOT_METRES_PER_HOUR } from '../mobility/schema.js';
import { asEntity, entityIndex, resourceDefinition, resourceState, resourcesOf, unitFactor, withQuantity } from './catalog.js';
import { entityRates, movementConsumers, round, type ConsumptionContext } from './consumption.js';

export type InventoryChange = { mode: 'set' | 'add' | 'fill' | 'unknown'; quantity?: number };

/**
 * Manually inspect-and-replenish: set, add to, fill to capacity or mark unknown one resource of one entity. Quantities
 * are in the resource's base unit. Returns the next military state; the caller records it as one journalled change.
 */
export function adjustInventory(military: Military, entityId: string, resourceId: string, change: InventoryChange): Military {
  const index = entityIndex(military.records);
  const entity = asEntity(index.get(entityId));
  if (!entity) throw Error('Select a positioned entity.');
  const definition = resourceDefinition(resourceId, military.settings);
  if (!definition) throw Error('Unknown resource: ' + resourceId + '.');
  const state = resourceState(entity, resourceId, index, military.settings)!;
  let next: MilitaryEntity;
  if (change.mode === 'unknown') {
    const rowIndex = entity.inventories.findIndex((row) => row.resourceId === resourceId);
    const inventories = rowIndex < 0 ? [...entity.inventories, { resource: definition.name, resourceId, unit: definition.unit }]
      : entity.inventories.map((row, i) => i === rowIndex ? { ...row, quantity: undefined } : row);
    next = { ...entity, inventories } as MilitaryEntity;
  } else {
    let quantity: number;
    if (change.mode === 'fill') {
      if (state.capacity === undefined) throw Error(entity.name + ': the capacity of ' + definition.name + ' is unknown. Enter a quantity instead.');
      quantity = state.capacity;
    } else {
      if (!(change.quantity! >= 0) || !Number.isFinite(change.quantity)) throw Error('Enter a non-negative quantity.');
      if (change.mode === 'add' && state.quantity === undefined) throw Error(entity.name + ': the current quantity is unknown. Set a quantity instead.');
      quantity = change.mode === 'add' ? state.quantity! + change.quantity! : change.quantity!;
    }
    if (state.capacity !== undefined && quantity > state.capacity + 1e-9 && !entity.inventories[state.rowIndex]?.capacityException)
      throw Error(entity.name + ': ' + round(quantity) + ' ' + definition.unit + ' exceeds the capacity of ' + round(state.capacity) + ' ' + definition.unit + '.');
    next = withQuantity(entity, resourceId, quantity, military.settings);
  }
  const before = entity.inventories.find((row) => row.resourceId === resourceId);
  const after = next.inventories.find((row) => row.resourceId === resourceId)!;
  return installRecord(military, { ...next, ...recordMetadata('inventory', entity),
    lastInventoryAdjustment: { resource: after.resource, unit: after.unit, previous: before?.quantity, current: after.quantity, at: new Date().toISOString() } });
}

export type ResourceRow = {
  entityId: string; name: string; resourceId: string; resource: string; unit: string; quantity?: number; capacity?: number;
  percent?: number; reserve: number; usable?: number; movingPerHour?: number; movingPerKm?: number; stationaryPerHour?: number;
  enduranceHours?: number; rangeKm?: number; unknown?: string;
};

/**
 * Inspect the resources of a subject: each consumer's authoritative inventories and, at a planning speed and mode,
 * consumption estimates, endurance and range. A formation's endurance is that of its most limiting consumer. Derived
 * totals are returned separately and are never authoritative quantities.
 */
export function resourceOutlook(military: Military, subjectId: string, plan: { metersPerHour?: number; modeId?: string; railway?: boolean; terrain?: string } = {}) {
  const index = entityIndex(military.records);
  const subject = describeSubject(military.records, subjectId);
  const record = asEntity(index.get(subjectId));
  if (!record) return { rows: [], derived: [], limiting: undefined };
  const consumers = subject?.domain ? movementConsumers(subject) : [record];
  const moving: ConsumptionContext = { activity: 'Moving', metersPerHour: plan.metersPerHour, modeId: plan.modeId, railway: plan.railway, terrain: plan.terrain };
  const rows: ResourceRow[] = [];
  const holders = new Map(consumers.map((item) => [item.id, item]));
  if (!holders.has(record.id)) holders.set(record.id, record);
  for (const entity of holders.values()) {
    const movingRates = plan.metersPerHour ? entityRates(entity, index, moving) : [];
    const stationaryRates = entityRates(entity, index, { activity: 'Stationary' });
    const ids = new Set([...resourcesOf(entity, index), ...movingRates.map((item) => item.resourceId)]);
    for (const resourceId of ids) {
      const state = resourceState(entity, resourceId, index, military.settings);
      if (!state) continue;
      const m = movingRates.filter((item) => item.resourceId === resourceId), st = stationaryRates.filter((item) => item.resourceId === resourceId);
      const perSecond = m.reduce((sum, item) => sum + item.perSecond, 0), perMetre = m.reduce((sum, item) => sum + item.perMetre, 0);
      const usable = state.quantity === undefined ? undefined : Math.max(0, state.quantity - state.reserve);
      const perHourMoving = plan.metersPerHour ? perSecond * 3600 + perMetre * plan.metersPerHour : undefined;
      const consumes = holders.has(entity.id) && consumers.includes(entity);
      rows.push({ entityId: entity.id, name: entity.name, resourceId, resource: state.name, unit: state.unit, quantity: state.quantity,
        capacity: state.capacity, percent: state.quantity !== undefined && state.capacity ? state.quantity / state.capacity * 100 : undefined,
        reserve: state.reserve, usable, unknown: m.find((item) => item.unknown)?.unknown,
        movingPerHour: consumes && perHourMoving ? perHourMoving : undefined,
        movingPerKm: consumes && perHourMoving && plan.metersPerHour ? perHourMoving / (plan.metersPerHour / 1000) : undefined,
        stationaryPerHour: st.length ? st.reduce((sum, item) => sum + item.perSecond * 3600, 0) : undefined,
        enduranceHours: consumes && usable !== undefined && perHourMoving ? usable / perHourMoving : undefined,
        rangeKm: consumes && usable !== undefined && perHourMoving && plan.metersPerHour ? usable / perHourMoving * plan.metersPerHour / 1000 : undefined });
    }
  }
  const limiting = rows.filter((item) => item.enduranceHours !== undefined).sort((a, b) => a.enduranceHours! - b.enduranceHours!)[0];
  const derived = new Map<string, { resourceId: string; resource: string; unit: string; quantity: number; unknown: number; capacity?: number }>();
  for (const row of rows) {
    const total = derived.get(row.resourceId) ?? { resourceId: row.resourceId, resource: row.resource, unit: row.unit, quantity: 0, unknown: 0, capacity: 0 };
    if (row.quantity === undefined) total.unknown++; else total.quantity += row.quantity;
    total.capacity = row.capacity === undefined || total.capacity === undefined ? undefined : total.capacity + row.capacity;
    derived.set(row.resourceId, total);
  }
  return { rows, derived: [...derived.values()], limiting };
}

/** Convert a planning speed in knots to metres per hour. */
export const knots = (value: number) => value * KNOT_METRES_PER_HOUR;
export { unitFactor };

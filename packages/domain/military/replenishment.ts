import { asEntity, entityIndex, resourceState, withQuantity } from '../resources/catalog.js';
import { effectiveShip, installRecord, shipsOf } from './operations.js';
import { geographicOffset, resolvePoses } from './positions.js';
import { recordMetadata, type Military, type MilitaryRecord } from './schema.js';
import { shipFuelResource } from './statistics.js';

/**
 * Underway replenishment: an oiler transfers ship fuel from its tanker cargo to individual ships or to every ship of a
 * naval formation. The oiler keeps its own propulsion bunkers (class fuel capacity) and its inventory reserve; only
 * the remainder is transferable. Receivers take at most their free capacity. Nothing is assumed when a quantity or
 * capacity is unknown: the ship is listed with the reason and receives nothing. Distances are reported, not limited.
 */
export type TransferRequest = {
  oilerId: string;
  /** Ships or naval formations. A formation expands to every ship in its physical tree. */
  targetIds: string[];
  /** Total tonnes to distribute in proportion to free capacity. Omit to fill every receiver as far as cargo allows. */
  totalTonnes?: number;
  /** Explicit tonnes per ship. Overrides the proportional share for the listed ships. */
  perShip?: Record<string, number>;
};
export type TransferRow = { shipId: string; name: string; before?: number; capacity?: number; space?: number; tonnes: number; distanceKm?: number; note?: string };
export type TransferPlan = { oilerId: string; oiler: string; available: number; transferred: number; rows: TransferRow[]; warnings: string[] };

type Ship = Extract<MilitaryRecord, { kind: 'ship' }>;
const round = (value: number) => Math.round(value * 1000) / 1000;

export function planFuelTransfer(military: Military, request: TransferRequest): TransferPlan {
  const index = entityIndex(military.records), warnings: string[] = [];
  const oiler = index.get(request.oilerId);
  if (oiler?.kind !== 'ship') throw Error('Choose an oiler (a ship) as the source.');
  const spec = effectiveShip(oiler, index.get(oiler.templateId ?? ''));
  if (!spec.tankerCapacityTonnes) throw Error(oiler.name + ' has no recorded tanker capacity and cannot transfer fuel cargo.');
  const source = resourceState(oiler, shipFuelResource, index, military.settings)!;
  if (source.quantity === undefined) throw Error(oiler.name + ': the ship fuel quantity is unknown.');
  if (spec.fuelCapacityTonnes === undefined) warnings.push(oiler.name + ': propulsion fuel capacity is unknown, so only the inventory reserve is protected.');
  const available = Math.max(0, source.quantity - source.reserve - (spec.fuelCapacityTonnes ?? 0));
  const poses = resolvePoses(military.records), origin = poses.get(oiler.id)?.coordinates;
  const ships = new Map<string, Ship>();
  for (const id of request.targetIds) {
    const target = index.get(id);
    if (!target || (target.kind !== 'ship' && target.kind !== 'naval')) throw Error('Fuel can be transferred to ships and naval formations only.');
    for (const ship of shipsOf(target, military.records)) if (ship.id !== oiler.id) ships.set(ship.id, ship);
  }
  if (!ships.size) throw Error('No receiving ships were selected.');
  const rows: TransferRow[] = [...ships.values()].map((ship) => {
    const state = resourceState(ship, shipFuelResource, index, military.settings)!;
    const at = poses.get(ship.id)?.coordinates;
    const distanceKm = origin && at ? round(geographicOffset(origin, at).distance / 1000) : undefined;
    const base = { shipId: ship.id, name: ship.name, before: state.quantity, capacity: state.capacity, distanceKm, tonnes: 0 };
    if (state.quantity === undefined) return { ...base, note: 'Fuel quantity unknown.' };
    if (state.capacity === undefined) return { ...base, note: 'Fuel capacity unknown.' };
    return { ...base, space: Math.max(0, state.capacity - state.quantity) };
  });
  let remaining = Math.min(available, request.totalTonnes ?? Infinity);
  for (const row of rows) {
    const asked = request.perShip?.[row.shipId];
    if (asked === undefined || row.space === undefined) continue;
    if (!(asked >= 0)) throw Error('Enter non-negative tonnes for ' + row.name + '.');
    row.tonnes = Math.min(asked, row.space, remaining);
    if (row.tonnes < asked) row.note = 'Limited by ' + (row.space < asked ? 'free capacity' : 'transferable cargo') + '.';
    remaining -= row.tonnes;
  }
  const shared = rows.filter((row) => request.perShip?.[row.shipId] === undefined && row.space);
  const space = shared.reduce((sum, row) => sum + row.space!, 0);
  if (space > 0 && remaining > 0) {
    const fraction = Math.min(1, remaining / space);
    for (const row of shared) row.tonnes = round(row.space! * fraction);
    if (fraction < 1) warnings.push('Transferable cargo covers ' + Math.round(fraction * 100) + '% of the free capacity; it is shared in proportion.');
  }
  for (const row of rows) row.tonnes = round(row.tonnes);
  const transferred = round(rows.reduce((sum, row) => sum + row.tonnes, 0));
  if (!available) warnings.push(oiler.name + ' has no transferable fuel above its own bunkers and reserve.');
  return { oilerId: oiler.id, oiler: oiler.name, available: round(available), transferred, rows, warnings };
}

/** Commit a fuel transfer: the oiler's inventory falls by exactly what the receivers gain. */
export function transferFuel(military: Military, request: TransferRequest): { military: Military; plan: TransferPlan } {
  const plan = planFuelTransfer(military, request);
  if (!plan.transferred) throw Error('Nothing to transfer.');
  let next = military;
  const at = new Date().toISOString();
  const change = (id: string, delta: number) => {
    const index = entityIndex(next.records), entity = asEntity(index.get(id))!;
    const state = resourceState(entity, shipFuelResource, index, next.settings)!;
    const updated = withQuantity(entity, shipFuelResource, state.quantity! + delta, next.settings);
    const row = updated.inventories.find((item) => item.resourceId === shipFuelResource)!;
    next = installRecord(next, { ...updated, ...recordMetadata('inventory', entity),
      lastInventoryAdjustment: { resource: row.resource, unit: row.unit, previous: state.quantity, current: row.quantity, at } });
  };
  change(plan.oilerId, -plan.transferred);
  for (const row of plan.rows) if (row.tonnes > 0) change(row.shipId, row.tonnes);
  return { military: next, plan };
}

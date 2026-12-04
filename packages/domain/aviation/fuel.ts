import type { Military } from '../military/schema.js';
import { recordMetadata } from '../military/schema.js';
import { asEntity, entityIndex, resourceDefinition, resourceIds, resourceState, unitFactor, withQuantity } from '../resources/catalog.js';
import { fuelRate } from './characteristics.js';
import type { FlightContext, FlightLimits } from './flight.js';

export type FuelLoad = ReturnType<NonNullable<FlightLimits['load']>> & {
  military: Military;
  stock?: { hostId: string; before: number; after: number; loaded: number; at: string };
};

/** Transfer fuel from one configured host stock to the mission's onboard allocations at launch. */
export function loadAviationFuel(military: Military, ctx: FlightContext, at: string): FuelLoad {
  const index = entityIndex(military.records), host = asEntity(index.get(ctx.mission.originId));
  if (!host) return { military, error: 'Aviation fuel loading requires an available departure host.' };
  const stock = resourceState(host, resourceIds.aviationFuel, index, military.settings);
  if (stock?.quantity === undefined) return { military, warning: 'Aviation fuel stock is untracked or unknown at ' + host.name + '. Flight uses its configured endurance.' };
  const definition = resourceDefinition(resourceIds.aviationFuel, military.settings);
  const litreFactor = definition && unitFactor(definition, 'L');
  if (!litreFactor) return { military, error: 'The aviation fuel resource requires a compatible volume unit.' };
  const configurations = new Map(ctx.group.perfs.map((perf) => [perf.typeId, perf]));
  const rows = ctx.mission.allocations.map((item) => {
    const perf = configurations.get(item.templateId);
    const rate = perf && ctx.knots !== undefined ? fuelRate(perf, ctx.knots).litresPerHour : undefined;
    const capacity = perf?.fuelCapacityLitres.value;
    return { item, rate, capacity };
  });
  if (rows.some(({ rate, capacity }) => rate === undefined || capacity === undefined))
    return { military, error: 'Aviation fuel loading at ' + host.name + ' requires a configured fuel capacity and consumption rate for every allocation.' };
  const capacity = rows.reduce((sum, row) => sum + row.capacity! * row.item.quantity, 0);
  const available = Math.max(0, stock.quantity - stock.reserve) / litreFactor, loaded = Math.min(capacity, available);
  if (loaded <= 1e-9 && rows.some((row) => row.rate! > 0))
    return { military, error: 'Aviation fuel is exhausted above the reserve at ' + host.name + '.' };
  const fraction = capacity > 0 ? loaded / capacity : 0;
  const allocations = rows.map(({ capacity, item, rate }) => ({
    ...item, loadedLitres: capacity! * item.quantity * fraction, remainingLitres: capacity! * item.quantity * fraction,
    litresPerHour: rate! * item.quantity,
  }));
  const after = stock.quantity - loaded * litreFactor;
  const record = { ...withQuantity(host, resourceIds.aviationFuel, after, military.settings), ...recordMetadata('inventory', host) };
  return { military: loaded > 0 ? { ...military, records: military.records.map((item) => item.id === host.id ? record : item) } : military,
    stock: { hostId: host.id, before: stock.quantity / litreFactor, after: after / litreFactor, loaded, at }, fuel: { sourceId: host.id, allocations },
    ...(fraction < 1 ? { warning: 'Aviation fuel stock at ' + host.name + ' permitted a partial load.' } : {}) };
}

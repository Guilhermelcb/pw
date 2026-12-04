import type { Scenario } from '../model.js';
import { validateMilitary } from '../military/operations.js';
import { militaryRecordSchema, type MilitaryRecord } from '../military/schema.js';
import { refreshOrder, saveOrder } from '../movement/orders.js';

const note = 'Fictional demonstration value, not a historical figure.';
const demo = { status: 'Demonstration' as const, note };
const row = (resourceId: string, resource: string, unit: string, quantity: number, extra: object = {}) =>
  ({ resource, resourceId, unit, quantity, source: 'Fictional sandbox', ...extra });

/**
 * Fictional resource examples for the Campaign clocks sandbox. Every rate, capacity and quantity is invented for
 * demonstration and labelled as such:
 *
 * - Tern Task Force is limited by Skua, which carries little fuel above its reserve.
 * - Brass Motor Regiment (attached to Kestrel Division) and Copper Motor Brigade consume ground fuel by distance;
 *   Copper's railway leg uses no ordinary ground fuel.
 * - Ash and Fern regiments (rifle regiment composition) consume general supplies while moving and while stationary.
 * - Lark Company consumes supplies while stationary; Puffin Flight holds aviation fuel for future air operations.
 */
export function withResourceExamples(s: Scenario): Scenario {
  const patches: Record<string, (record: Record<string, unknown>) => Record<string, unknown>> = {
    'demo-escort-class': (r) => ({ notes: 'Fuel profile: ' + note, specs: { ...(r.specs as object), fuelCapacityTonnes: 120,
      fuelProfile: [{ knots: 10, tonnesPerHour: 1 }, { knots: 16, tonnesPerHour: 2.2 }, { knots: 25, tonnesPerHour: 5 }] } }),
    'demo-carrier-class': (r) => ({ notes: 'Fuel profile: ' + note, specs: { ...(r.specs as object), fuelCapacityTonnes: 600,
      fuelProfile: [{ knots: 10, tonnesPerHour: 4 }, { knots: 14, tonnesPerHour: 6 }, { knots: 20, tonnesPerHour: 9 }] } }),
    albatross: () => ({ inventories: [row('ship-fuel', 'Ship fuel', 't', 480, { reserve: 60 })] }),
    skua: () => ({ inventories: [row('ship-fuel', 'Ship fuel', 't', 9, { reserve: 4 })] }),
    shearwater: () => ({ inventories: [row('ship-fuel', 'Ship fuel', 't', 95, { reserve: 12 })] }),
    gannet: () => ({ inventories: [row('ship-fuel', 'Ship fuel', 't', 70, { reserve: 12 })] }),
    'brass-motor': () => ({ inventories: [row('ground-fuel', 'Ground fuel', 'L', 6000)],
      resourceProfile: { capacities: [{ resourceId: 'ground-fuel', capacity: 9000, reserve: 500 }],
        rules: [{ resourceId: 'ground-fuel', activity: 'Moving', perKm: 60, terrainModifiers: { forest: 1.5, 'dense-forest': 2 }, ...demo }] } }),
    'copper-brigade': () => ({ inventories: [row('ground-fuel', 'Ground fuel', 'L', 9000), row('general-supplies', 'General supplies', 't', 40)],
      resourceProfile: { capacities: [{ resourceId: 'ground-fuel', capacity: 15000, reserve: 1000 }, { resourceId: 'general-supplies', capacity: 60 }],
        rules: [{ resourceId: 'ground-fuel', activity: 'Moving', perKm: 90, ...demo }, { resourceId: 'general-supplies', activity: 'Stationary', perHour: 0.4, ...demo }] } }),
    'demo-rifle-regiment': () => ({ resourceProfile: { capacities: [{ resourceId: 'general-supplies', capacity: 50 }],
      rules: [{ resourceId: 'general-supplies', activity: 'Moving', perHour: 0.8, ...demo }, { resourceId: 'general-supplies', activity: 'Stationary', perHour: 0.5, ...demo }] } }),
    'ash-regiment': () => ({ inventories: [row('general-supplies', 'General supplies', 't', 36)] }),
    'fern-regiment': () => ({ inventories: [row('general-supplies', 'General supplies', 't', 30)] }),
    'lark-company': () => ({ inventories: [row('general-supplies', 'General supplies', 't', 3)],
      resourceProfile: { capacities: [{ resourceId: 'general-supplies', capacity: 6 }], rules: [{ resourceId: 'general-supplies', activity: 'Stationary', perHour: 0.1, ...demo }] } }),
    'puffin-flight': () => ({ inventories: [row('aviation-fuel', 'Aviation fuel', 'L', 4000)] }),
  };
  const records = s.military.records.map((record): MilitaryRecord => patches[record.id]
    ? militaryRecordSchema.parse({ ...record, ...patches[record.id](record as Record<string, unknown>) }) : record);
  const military = { ...s.military, records };
  validateMilitary(military);
  let next: Scenario = { ...s, military };
  // Ship class characteristics are part of order snapshots: refresh prepared orders against the updated records.
  next = { ...next, orders: next.orders.map((order) => order.status === 'Ready' ? saveOrder(next, refreshOrder(next, order), 'Ready') : order) };
  return next;
}

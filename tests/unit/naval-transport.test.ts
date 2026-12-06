import { describe, expect, it } from 'vitest';
import { newScenario, parseScenario } from '../../packages/domain/model.js';
import { militaryRecordSchema, recordMetadata, type Military, type MilitaryRecord } from '../../packages/domain/military/schema.js';
import { validateMilitary } from '../../packages/domain/military/operations.js';
import { resolvePoses } from '../../packages/domain/military/positions.js';
import { planFuelTransfer, transferFuel } from '../../packages/domain/military/replenishment.js';
import { convoyOf, createConvoy, disembarkUnits, embarkUnits, transportSummary } from '../../packages/domain/military/transport.js';
import { attachPhysical } from '../../packages/domain/military/arrangements.js';
import { hostEligibility } from '../../packages/domain/aviation/characteristics.js';
import { planMission } from '../../packages/domain/aviation/flight.js';
import { saveMission } from '../../packages/domain/aviation/admin.js';

/** Fictional fixture: one oiler, two escorts in a task group, a seaplane cruiser, a transport and units ashore. */
const record = (kind: MilitaryRecord['kind'], id: string, fields: object) =>
  militaryRecordSchema.parse({ ...recordMetadata('create'), kind, id, name: 'Fictional ' + id, factionId: 'kestrel', ...fields });
const at = (lon: number, lat: number) => ({ mode: 'independent', coordinates: [lon, lat] });
const member = (formationId: string, east = 0) => ({ mode: 'formation-relative', formationId, frame: 'geographic', offsetMeters: { east, north: 0 } });
const fuel = (quantity: number, extra: object = {}) => [{ resourceId: 'ship-fuel', resource: 'Ship fuel', unit: 't', quantity, ...extra }];
function military(): Military {
  return { capacityPolicy: 'Warn', records: [
    record('faction', 'kestrel', { factionId: undefined }),
    record('ship-class', 'oiler-class', { specs: { fuelCapacityTonnes: 1000, tankerCapacityTonnes: 8000 } }),
    record('ship-class', 'escort-class', { specs: { fuelCapacityTonnes: 500 } }),
    record('ship-class', 'cruiser-class', { specs: { fuelCapacityTonnes: 2000, seaplaneCapacity: 3, carrierCapable: false, launchPerHour: 3, recoveryPerHour: 3, cruisingKnots: 14 } }),
    record('ship-class', 'transport-class', { specs: { troopCapacity: 1500, cargoTonnes: 3000 } }),
    record('naval', 'task-group', { position: at(130, 10), heading: 0 }),
    record('ship', 'oiler', { templateId: 'oiler-class', position: member('task-group'), inventories: fuel(6000, { reserve: 500 }) }),
    record('ship', 'escort-a', { templateId: 'escort-class', position: member('task-group', 1000), inventories: fuel(100) }),
    record('ship', 'escort-b', { templateId: 'escort-class', position: member('task-group', 2000), inventories: fuel(300) }),
    record('ship', 'cruiser', { templateId: 'cruiser-class', position: at(131, 10), inventories: fuel(1000) }),
    record('naval', 'lift-group', { position: at(129, 10), heading: 0 }),
    record('ship', 'transport', { templateId: 'transport-class', position: member('lift-group') }),
    record('aircraft-type', 'floatplane', { specs: { seaplane: true, cruisingKnots: 100, combatRadiusKm: 300, enduranceHours: 6 } }),
    record('aircraft-type', 'fighter', { specs: { carrierCapable: true, cruisingKnots: 150 } }),
    record('air', 'cruiser-flight', { position: { mode: 'hosted', hostId: 'cruiser' }, compositionComplete: true, aircraft: [{ templateId: 'floatplane', present: 2, operational: 2 }] }),
    record('air', 'fighter-wing', { position: at(128, 12), compositionComplete: true, aircraft: [{ templateId: 'fighter', present: 12 }] }),
    record('ground', 'regiment', { position: at(129, 11), strength: { basis: 'Direct', present: 1200 } }),
    record('ground', 'battalion', { position: at(129, 11), strength: { basis: 'Direct', present: 600 } }),
  ] };
}

describe('seaplane operations', () => {
  it('hosts seaplanes on seaplane ships without making them carriers', () => {
    const m = military(), index = new Map(m.records.map((item) => [item.id, item]));
    const floatplane = index.get('floatplane') as Extract<MilitaryRecord, { kind: 'aircraft-type' }>, fighter = index.get('fighter') as typeof floatplane;
    expect(hostEligibility(index.get('cruiser'), floatplane, index, 'launch').errors).toEqual([]);
    expect(hostEligibility(index.get('cruiser'), fighter, index, 'launch').errors.join(' ')).toMatch(/operates seaplanes only/);
    expect(validateMilitary(m)).toEqual([]);
    const crowded = { ...m, records: m.records.map((item) => item.id === 'cruiser-flight' && item.kind === 'air' ? { ...item, aircraft: [{ templateId: 'floatplane', present: 5 }] } : item) };
    expect(validateMilitary(crowded).join(' ')).toMatch(/5 seaplanes exceed the host capacity of 3/);
  });
  it('plans a reconnaissance mission from a seaplane cruiser like a carrier mission', () => {
    const base = newScenario('Fictional seaplane test');
    const s = parseScenario(JSON.parse(JSON.stringify({ ...base, military: military() })));
    const { scenario, mission } = saveMission(s, { name: 'Fictional search', type: 'Reconnaissance', originId: 'cruiser', recoveryId: 'cruiser',
      departureAt: '1941-12-08T01:00:00.000Z', waypoints: [[132, 10]], timeOnStationMinutes: 30, allocations: [{ unitId: 'cruiser-flight', templateId: 'floatplane', quantity: 2 }] });
    const plan = planMission(scenario, mission);
    expect(plan.checks.filter((item) => item.severity === 'error')).toEqual([]);
    expect(plan.phases.map((item) => item.phase)).toContain('Recovery');
  });
});

describe('oiler fuel transfer', () => {
  it('fills a whole formation from tanker cargo, protecting the oiler bunkers and reserve', () => {
    const plan = planFuelTransfer(military(), { oilerId: 'oiler', targetIds: ['task-group'] });
    // 6000 t on board − 500 t reserve − 1000 t own bunkers.
    expect(plan.available).toBe(4500);
    expect(plan.rows.map((row) => [row.shipId, row.tonnes])).toEqual([['escort-a', 400], ['escort-b', 200]]);
    const { military: after } = transferFuel(military(), { oilerId: 'oiler', targetIds: ['task-group'] });
    const qty = (id: string) => (after.records.find((item) => item.id === id) as Extract<MilitaryRecord, { kind: 'ship' }>).inventories[0].quantity;
    expect([qty('oiler'), qty('escort-a'), qty('escort-b')]).toEqual([5400, 500, 500]);
  });
  it('shares a limited total in proportion and honours per-ship amounts', () => {
    const shared = planFuelTransfer(military(), { oilerId: 'oiler', targetIds: ['escort-a', 'escort-b'], totalTonnes: 300 });
    expect(shared.rows.map((row) => row.tonnes)).toEqual([200, 100]);
    const explicit = planFuelTransfer(military(), { oilerId: 'oiler', targetIds: ['task-group', 'cruiser'], perShip: { 'escort-b': 50 } });
    expect(Object.fromEntries(explicit.rows.map((row) => [row.shipId, row.tonnes]))).toEqual({ 'escort-a': 400, 'escort-b': 50, cruiser: 1000 });
    expect(explicit.rows.find((row) => row.shipId === 'cruiser')!.distanceKm).toBeGreaterThan(100);
  });
  it('refuses ships without tanker capacity and leaves unknown quantities alone', () => {
    expect(() => planFuelTransfer(military(), { oilerId: 'escort-a', targetIds: ['escort-b'] })).toThrow(/no recorded tanker capacity/);
    const m = military();
    const unknown = { ...m, records: m.records.map((item) => item.id === 'escort-a' && item.kind === 'ship' ? { ...item, inventories: [] } : item) };
    const plan = planFuelTransfer(unknown, { oilerId: 'oiler', targetIds: ['task-group'] });
    expect(plan.rows.find((row) => row.shipId === 'escort-a')).toMatchObject({ tonnes: 0, note: 'Fuel quantity unknown.' });
  });
});

describe('embarkation and convoys', () => {
  it('embarks troops on a naval formation and checks troop capacity across its ships', () => {
    const one = embarkUnits(military(), ['regiment'], 'lift-group');
    expect(validateMilitary(one)).toEqual([]);
    const both = embarkUnits(one, ['battalion'], 'lift-group');
    expect(validateMilitary(both).join(' ')).toMatch(/1800 embarked troops exceed the troop capacity of 1500/);
    expect(transportSummary(both, 'lift-group')).toMatchObject({ ships: 1, troopCapacity: 1500, troops: 1800 });
    // Embarked troops follow the formation and land at its position.
    const poses = resolvePoses(both.records);
    expect(poses.get('regiment')!.coordinates).toEqual(poses.get('lift-group')!.coordinates);
    const landed = disembarkUnits(both, ['regiment', 'battalion']);
    expect(landed.records.find((item) => item.id === 'regiment')).toMatchObject({ position: { mode: 'independent', coordinates: [129, 10] } });
    // Attach chooses embarkation for ground units and a naval destination.
    expect(attachPhysical(military(), 'battalion', 'lift-group', 'geographic').records.find((item) => item.id === 'battalion'))
      .toMatchObject({ position: { mode: 'hosted', hostId: 'lift-group' } });
  });
  it('spawns a convoy for ground and air units, carries aircraft as cargo and dissolves when emptied', () => {
    const { military: m, convoyId } = createConvoy(military(), ['regiment', 'fighter-wing'], { name: 'Fictional convoy', cruisingKnots: 9 });
    const convoy = m.records.find((item) => item.id === convoyId)!;
    expect(convoy).toMatchObject({ kind: 'naval', aggregateCruisingKnots: 9, position: { mode: 'independent', coordinates: [129, 11] } });
    expect(convoyOf(convoy)?.convoy).toBe(true);
    expect(validateMilitary(m).join(' ')).toMatch(/troop capacity is unknown; embarkation is unverified/);
    expect(transportSummary(m, convoyId)!.embarked).toEqual([
      { id: 'fighter-wing', name: 'Fictional fighter-wing', kind: 'air', carried: true }, { id: 'regiment', name: 'Fictional regiment', kind: 'ground', carried: false }]);
    const partial = disembarkUnits(m, ['regiment'], [140, 20]);
    expect(partial.records.find((item) => item.id === 'regiment')).toMatchObject({ position: { coordinates: [140, 20] } });
    expect(partial.records.some((item) => item.id === convoyId)).toBe(true);
    expect(disembarkUnits(partial, ['fighter-wing']).records.some((item) => item.id === convoyId)).toBe(false);
    expect(() => createConvoy(military(), ['oiler'], { name: 'x' })).toThrow(/ground or air units/);
  });
});

import type { Scenario } from '../model.js';
import { militaryRecordSchema, recordMetadata, type RecordKind } from '../military/schema.js';
import { saveMission, scheduleMission, setAirfieldCondition, validateMission, type MissionInput } from './admin.js';

/** Every performance value below is fictional demonstration data, not a historical specification. */
export const fictionalNote = 'Fictional demonstration value; not a historical specification.';

/**
 * Add fictional aviation to a campaign sandbox based on the Terrain & Movement sandbox: three airfields (one closed),
 * land-based squadrons, the carrier-embarked Puffin Flight, and air missions covering reconnaissance, ferry, a patrol
 * launched from a moving carrier, an alternate recovery and a mission constrained by range and endurance.
 */
export function withAviationDemo(input: Scenario): Scenario {
  const record = (kind: RecordKind, id: string, name: string, fields: object = {}) =>
    ({ ...recordMetadata('create'), kind, id, name, factionId: 'kestrel', source: 'Fictional sandbox', ...fields });
  const at = (lon: number, lat: number) => ({ mode: 'independent', coordinates: [lon, lat] });
  const hosted = (hostId: string) => ({ mode: 'hosted', hostId });
  const airfield = (runwayMeters: number, extra: object = {}) => ({ category: 'Airfield', aviation: true, runwayMeters, runwaySurface: 'Grass (fictional)',
    aircraftCapacity: 24, launchPerHour: 12, recoveryPerHour: 12, ...extra });
  const records: unknown[] = input.military.records.map((item) => {
    if (item.id === 'demo-scout' && item.kind === 'aircraft-type') return { ...item, notes: fictionalNote, specs: {
      ...item.specs, role: 'Carrier scout', cruisingKnots: 140, maximumKnots: 200, combatRadiusKm: 320, enduranceHours: 4.5, ferryKm: 1500,
      fuelCapacityLitres: 700, fuelProfile: [{ knots: 120, litresPerHour: 120 }, { knots: 140, litresPerHour: 140 }, { knots: 180, litresPerHour: 200 }],
      carrierCapable: true, provisional: ['enduranceHours'], externalFuelConfiguration: 'One fictional 300 L drop tank', externalFuelCapacityLitres: 300,
      externalFuelRangeKm: 2100, externalFuelCombatRadiusKm: 450,
      profiles: [{ label: 'Long-range search', radiusKm: 420, enduranceHours: 5.5, reserveMinutes: 30, cruisingKnots: 120, provisional: true,
        missionTypes: ['Search', 'Reconnaissance'], note: fictionalNote }] } };
    if (item.id === 'albatross' && item.kind === 'ship') return { ...item, overrides: { ...item.overrides, launchPerHour: 20, recoveryPerHour: 15 },
      inventories: [...item.inventories, { resourceId: 'aviation-fuel', resource: 'Aviation fuel', unit: 'L', quantity: 7500, capacity: 9000 }] };
    if (item.id === 'puffin-flight' && item.kind === 'air')
      return { ...item, echelon: 'Flight', compositionComplete: true, aircraft: [{ templateId: 'demo-scout', present: 6, operational: 6, damaged: 0 }] };
    return item;
  });
  records.push(
    record('aircraft-type', 'demo-patrol-boat', 'Demonstration patrol aircraft', { notes: fictionalNote, specs: { role: 'Maritime reconnaissance',
      cruisingKnots: 110, maximumKnots: 160, combatRadiusKm: 600, enduranceHours: 9, ferryKm: 2400, fuelCapacityLitres: 4000,
      fuelProfile: [{ knots: 100, litresPerHour: 330 }, { knots: 130, litresPerHour: 420 }], carrierCapable: false } }),
    record('aircraft-type', 'demo-transport', 'Demonstration light transport', { notes: fictionalNote, specs: { role: 'Transport',
      cruisingKnots: 130, maximumKnots: 170, ferryKm: 1100, enduranceHours: 6, fuelCapacityLitres: 1800, fuelProfile: [{ knots: 110, litresPerHour: 240 }, { knots: 150, litresPerHour: 320 }],
      carrierCapable: false, passengerCapacity: 12, cargoCapacityKg: 1500 } }),
    record('command', 'kestrel-air-wing', 'Kestrel Air Wing', { parentId: 'kestrel-command', classification: 'Wing' }),
    record('installation', 'kite-field', 'Kite Field', { condition: 'Operational', position: at(124.15, 17.25), notes: 'Fictional airfield.',
      capabilities: [airfield(1200)], inventories: [{ resourceId: 'aviation-fuel', resource: 'Aviation fuel', unit: 'L', quantity: 20000, capacity: 25000 }] }),
    record('installation', 'osprey-field', 'Osprey Field', { condition: 'Operational', position: at(124.55, 16.78), notes: 'Fictional airfield.',
      capabilities: [airfield(1000, { aircraftCapacity: 12 })] }),
    record('installation', 'plover-strip', 'Plover Strip', { condition: 'Operational', position: at(124.95, 17.4), notes: 'Fictional forward strip.',
      capabilities: [airfield(800, { aircraftCapacity: 8, launchPerHour: undefined, recoveryPerHour: undefined })] }),
    record('air', 'merlin-squadron', 'Merlin Reconnaissance Squadron', { parentId: 'kestrel-air-wing', echelon: 'Squadron', position: hosted('kite-field'),
      compositionComplete: true, aircraft: [{ templateId: 'demo-patrol-boat', authorized: 8, present: 6, operational: 4, damaged: 1, unavailable: 1 }] }),
    record('air', 'harrier-squadron', 'Harrier Transport Squadron', { parentId: 'kestrel-air-wing', echelon: 'Squadron', position: hosted('kite-field'),
      compositionComplete: true, aircraft: [{ templateId: 'demo-transport', authorized: 4, present: 4, operational: 4, damaged: 0 }] }),
  );
  let s: Scenario = { ...input, military: { ...input.military, records: records.map((item) => militaryRecordSchema.parse(item)) } };
  s = setAirfieldCondition(s, 'plover-strip', 'Closed', 'Fictional cratered runway', 'Fictional demonstration closure.');
  const scout = (quantity: number) => [{ unitId: 'puffin-flight', templateId: 'demo-scout', quantity }];
  const plans: (MissionInput & { schedule: boolean })[] = [
    { name: 'Merlin reconnaissance sweep', type: 'Reconnaissance', allocations: [{ unitId: 'merlin-squadron', templateId: 'demo-patrol-boat', quantity: 2 }],
      originId: 'kite-field', departureAt: '1941-12-08T02:00:00.000Z', waypoints: [[124.9, 17.9], [125.3, 18.1]], areaRadiusKm: 40,
      timeOnStationMinutes: 60, recoveryId: 'kite-field', schedule: true },
    { name: 'Harrier ferry to Osprey Field', type: 'Ferry', allocations: [{ unitId: 'harrier-squadron', templateId: 'demo-transport', quantity: 4 }],
      originId: 'kite-field', departureAt: '1941-12-08T03:00:00.000Z', waypoints: [], recoveryId: 'osprey-field', schedule: true },
    { name: 'Puffin patrol from the moving carrier', type: 'Patrol', allocations: scout(4), originId: 'albatross', departureAt: '1941-12-08T02:00:00.000Z',
      waypoints: [[126.15, 17.35]], areaRadiusKm: 30, timeOnStationMinutes: 45, recoveryId: 'albatross', alternateRecoveryId: 'kite-field', schedule: true },
    { name: 'Puffin search with alternate recovery', type: 'Search', allocations: scout(2), originId: 'albatross', departureAt: '1941-12-08T06:00:00.000Z',
      waypoints: [[125.2, 17.7]], timeOnStationMinutes: 30, recoveryId: 'plover-strip', alternateRecoveryId: 'kite-field', profile: 'Long-range search', schedule: true },
    { name: 'Merlin long-range probe (exceeds radius)', type: 'Reconnaissance', allocations: [{ unitId: 'merlin-squadron', templateId: 'demo-patrol-boat', quantity: 2 }],
      originId: 'kite-field', departureAt: '1941-12-08T12:00:00.000Z', waypoints: [[129.5, 19.5]], timeOnStationMinutes: 120, recoveryId: 'kite-field', schedule: false },
  ];
  for (const { schedule, ...plan } of plans) {
    const saved = saveMission(s, { ...plan, notes: 'Fictional demonstration mission.' }, 'Fictional demonstration mission.');
    s = validateMission(saved.scenario, saved.mission.id).scenario;
    if (schedule && s.aviation.missions.find((item) => item.id === saved.mission.id)?.status === 'Validated')
      s = scheduleMission(s, saved.mission.id, 'Fictional demonstration launch.');
  }
  return s;
}

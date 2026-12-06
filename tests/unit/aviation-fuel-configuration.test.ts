import { describe, expect, it } from 'vitest';
import { newScenario, parseScenario } from '../../packages/domain/model.js';
import { militaryRecordSchema, recordMetadata, type MilitaryRecord } from '../../packages/domain/military/schema.js';
import { performance } from '../../packages/domain/aviation/characteristics.js';
import { planMission } from '../../packages/domain/aviation/flight.js';
import { saveMission, type MissionInput } from '../../packages/domain/aviation/admin.js';
import { gameplayPackageSchema } from '../../packages/domain/military/gameplay.js';
import { validateResearch, researchFromCsv, researchJsonSchema } from '../../packages/domain/catalog/research.js';
import { commitImport, emptyCatalog, planImport } from '../../packages/domain/catalog/catalog.js';
import { applyCatalog, planCatalogApplication } from '../../packages/domain/catalog/apply.js';
import { characteristicByKey } from '../../packages/domain/catalog/dictionary.js';

const issues = (result: ReturnType<typeof validateResearch>, level: 'error' | 'warning') => result.issues.filter((item) => item.level === level).map((item) => item.message);

type AircraftType = Extract<MilitaryRecord, { kind: 'aircraft-type' }>;
const t0 = Date.parse('1941-12-08T00:00:00.000Z');
const record = (kind: MilitaryRecord['kind'], id: string, fields: object) =>
  militaryRecordSchema.parse({ ...recordMetadata('create'), kind, id, name: 'Fictional ' + id, ...fields });
const fixed = (lon: number, lat: number) => ({ mode: 'independent', coordinates: [lon, lat] });
/** Fictional values only. */
const fighterSpecs = { cruisingKnots: 150, maximumKnots: 250, combatRadiusKm: 300, ferryKm: 900, enduranceHours: 3, fuelCapacityLitres: 400,
  fuelProfile: [{ knots: 100, litresPerHour: 80 }, { knots: 200, litresPerHour: 160 }], carrierCapable: false,
  externalFuelConfiguration: 'One fictional 200 L drop tank', externalFuelCapacityLitres: 200, externalFuelRangeKm: 1500, externalFuelCombatRadiusKm: 500 };
function fixture(specs: object = fighterSpecs) {
  const s = newScenario('Fictional fuel configuration test');
  const records = [
    record('aircraft-type', 'fighter', { specs }),
    record('installation', 'west-field', { position: fixed(0, 0), capabilities: [{ category: 'Airfield', aviation: true, runwayMeters: 1000, aircraftCapacity: 40 }] }),
    record('air', 'squadron', { position: { mode: 'hosted', hostId: 'west-field' }, compositionComplete: true, aircraft: [{ templateId: 'fighter', present: 6, operational: 6 }] }),
  ];
  return parseScenario(JSON.parse(JSON.stringify({ ...s, military: { records, capacityPolicy: 'Warn' } })));
}
const input = (fields: Partial<MissionInput> = {}): MissionInput => ({ name: 'Fictional sweep', type: 'Strike', originId: 'west-field', recoveryId: 'west-field',
  departureAt: new Date(t0 + 3_600_000).toISOString(), waypoints: [[3.6, 0]], allocations: [{ unitId: 'squadron', templateId: 'fighter', quantity: 2 }], ...fields });
const plan = (s: ReturnType<typeof fixture>, fields: Partial<MissionInput> = {}) => {
  const { scenario, mission } = saveMission(s, input(fields));
  return planMission(scenario, mission);
};

describe('aircraft characteristic migration', () => {
  it('archives retired characteristics instead of dropping them, and the operational model ignores them', () => {
    const type = record('aircraft-type', 'old', { specs: { combatRadiusKm: 300, minimumRunwayMeters: 600, reconnaissanceRangeKm: 1400, provisional: ['minimumRunwayMeters', 'combatRadiusKm'] } }) as AircraftType;
    expect(type.specs).not.toHaveProperty('minimumRunwayMeters');
    expect(type.specs).not.toHaveProperty('reconnaissanceRangeKm');
    expect(type.specs.archivedCharacteristics).toEqual({ minimumRunwayMeters: { value: 600, provisional: true }, reconnaissanceRangeKm: { value: 1400 } });
    expect(type.specs.provisional).toEqual(['combatRadiusKm']);
    // Parsing again is stable.
    expect(militaryRecordSchema.parse(JSON.parse(JSON.stringify(type)))).toEqual(type);
    expect(Object.keys(performance(type))).not.toContain('minimumRunwayMeters');
  });
  it('ignores retired values in older gameplay packages', () => {
    const pkg = gameplayPackageSchema.parse({ id: 'fictional', name: 'Fictional', version: '1', aircraft: { default: { minimumRunwayMeters: 600 },
      types: [{ match: 'Fictional', combatRadiusKm: 300, reconnaissanceRangeKm: 900 }] } });
    expect(pkg.aircraft.default).toEqual({});
    expect(pkg.aircraft.types[0]).toEqual({ match: 'Fictional', combatRadiusKm: 300 });
  });
});

describe('internal and external fuel configurations', () => {
  it('uses absolute external-fuel figures and never mixes them with internal ones', () => {
    const type = fixture().military.records.find((item) => item.id === 'fighter') as AircraftType;
    const internal = performance(type), external = performance(type, undefined, 'External');
    expect(internal).toMatchObject({ radiusKm: { value: 300 }, ferryKm: { value: 900 }, fuelCapacityLitres: { value: 400 }, enduranceHours: { value: 3 } });
    expect(external).toMatchObject({ radiusKm: { value: 500, source: 'External fuel' }, ferryKm: { value: 1500, source: 'External fuel' },
      fuelCapacityLitres: { value: 600 }, internalFuelLitres: { value: 400 }, externalFuelLitres: { value: 200 }, externalFuelConfiguration: 'One fictional 200 L drop tank' });
    // Internal-only endurance does not describe a flight with external tanks.
    expect(external.enduranceHours.value).toBeUndefined();
  });
  it('never derives an external combat radius from the external range', () => {
    const { externalFuelCombatRadiusKm: _omit, ...specs } = fighterSpecs;
    void _omit;
    const type = fixture(specs).military.records.find((item) => item.id === 'fighter') as AircraftType;
    expect(performance(type, undefined, 'External').radiusKm.value).toBeUndefined();
    expect(performance(type, undefined, 'External').ferryKm.value).toBe(1500);
  });
  it('plans a mission beyond the internal radius only with external fuel', () => {
    const s = fixture();
    // About 400 km out: beyond the 300 km internal radius, within the 500 km external radius.
    const internal = plan(s);
    expect(internal.feasibility).toBe('Infeasible');
    expect(internal.checks.some((item) => item.code === 'radius' && /combat radius of 300 km/.test(item.message))).toBe(true);
    const external = plan(s, { fuelConfiguration: 'External' });
    expect(external.checks.some((item) => item.code === 'radius')).toBe(false);
    expect(external.checks.some((item) => item.code === 'fuel-configuration' && /600 L in total/.test(item.message))).toBe(true);
    expect(external.checks.some((item) => item.code === 'unverified' && /Endurance with external fuel/.test(item.message))).toBe(true);
  });
  it('reports a missing external configuration as unverified instead of using internal values', () => {
    const { externalFuelCombatRadiusKm: _a, externalFuelCapacityLitres: _b, externalFuelRangeKm: _c, externalFuelConfiguration: _d, ...specs } = fighterSpecs;
    void [_a, _b, _c, _d];
    const result = plan(fixture(specs), { fuelConfiguration: 'External' });
    expect(result.checks.some((item) => /no documented external fuel configuration/.test(item.message))).toBe(true);
    expect(result.checks.some((item) => item.code === 'radius')).toBe(false);
    expect(result.checks.some((item) => /Combat radius with external fuel is unknown/.test(item.message))).toBe(true);
  });
});

describe('research format and catalog for external fuel and transport capacity', () => {
  const source = { id: 'S1', citation: 'Fictional source' };
  const dataset = (observations: object[]) => ({ format: 'pacific-atlas-research', formatVersion: 1, datasetId: 'fictional-external', title: 'Fictional',
    sources: [source], entries: [{ catalogId: 'aircraft:fictional-fighter', entityType: 'aircraft', name: 'Fictional fighter', inventoryIds: ['inv:aircraft:fictional-fighter'], observations }] });
  const observation = (characteristic: string, value: number | null, unit: string, externalFuel?: string, valueStatus = 'Reported') =>
    ({ characteristic, value, unit, valueStatus, sourceIds: valueStatus === 'Reported' ? ['S1'] : [], confidence: 'Medium', ...(externalFuel ? { conditions: { externalFuel } } : {}) });

  it('requires the configuration on external fuel observations and keeps Unknown and Not applicable distinct from zero', () => {
    const missing = validateResearch(dataset([observation('externalFuelRangeKm', 1500, 'km')]));
    expect(issues(missing, 'error').join(' ')).toMatch(/externalFuelRangeKm needs conditions.externalFuel/);
    const statuses = validateResearch(dataset([
      { characteristic: 'externalFuelCapacityLitres', value: null, valueStatus: 'Not applicable', confidence: 'High' },
      { characteristic: 'passengerCapacity', value: null, valueStatus: 'Unknown', confidence: 'Low' },
      observation('cargoCapacityKg', 0, 'kg'),
    ]));
    expect(issues(statuses, 'error')).toEqual([]);
    const values = statuses.entries[0].observations.map((item) => [item.characteristic, item.valueStatus, item.canonical]);
    expect(values).toEqual([['externalFuelCapacityLitres', 'Not applicable', null], ['passengerCapacity', 'Unknown', null], ['cargoCapacityKg', 'Reported', 0]]);
    expect(issues(validateResearch(dataset([{ characteristic: 'externalFuelRangeKm', value: 0, valueStatus: 'Unknown', confidence: 'Low' }])), 'error'))
      .toEqual(['Unknown observations must have a null value.']);
  });
  it('accepts retired characteristics only as archival evidence', () => {
    const result = validateResearch(dataset([observation('minimumRunwayMeters', 600, 'm')]));
    expect(issues(result, 'error')).toEqual([]);
    expect(issues(result, 'warning').join(' ')).toMatch(/minimumRunwayMeters is retired/);
    expect(characteristicByKey.get('minimumRunwayMeters')).toMatchObject({ research: false, simulation: false, retired: true });
    expect(characteristicByKey.get('minimumRunwayMeters')!.target).toBeUndefined();
    const schema = JSON.stringify(researchJsonSchema());
    expect(schema).toContain('externalFuelCombatRadiusKm');
    expect(schema).not.toContain('reconnaissanceRangeKm');
  });
  it('reads the external fuel configuration from CSV', () => {
    const csv = 'catalogId,entityType,name,characteristic,value,unit,valueStatus,externalFuel,sourceIds,confidence\n' +
      'aircraft:fictional-fighter,aircraft,Fictional fighter,externalFuelRangeKm,1500,km,Reported,One 200 L tank,S1,Medium\n';
    const parsed = researchFromCsv(csv, { datasetId: 'fictional-csv', title: 'Fictional', sourcesCsv: 'id,citation\nS1,Fictional source\n' }) as ReturnType<typeof dataset>;
    expect(validateResearch(parsed).entries[0].observations[0].conditions).toEqual({ externalFuel: 'One 200 L tank' });
  });
  it('keeps every configuration, applies one consistent configuration, and never combines passengers, cargo and payload', () => {
    const validated = validateResearch(dataset([
      observation('externalFuelCapacityLitres', 200, 'L', 'One 200 L tank'),
      observation('externalFuelCapacityLitres', 400, 'L', 'Two 200 L tanks'),
      observation('externalFuelRangeKm', 1500, 'km', 'One 200 L tank'),
      observation('externalFuelRangeKm', 2000, 'km', 'Two 200 L tanks'),
      observation('externalFuelCombatRadiusKm', 650, 'km', 'Two 200 L tanks'),
      observation('passengerCapacity', 10, 'persons'), observation('cargoCapacityKg', 1200, 'kg'), observation('payloadKg', 500, 'kg'),
    ]));
    expect(issues(validated, 'error')).toEqual([]);
    const meta = { actor: 'Fictional administrator', at: '1941-12-01T00:00:00.000Z' };
    const importPlan = planImport(emptyCatalog(), validated, { strategy: 'upgrade' });
    const capacity = importPlan.entries[0].values.find((item) => item.key === 'externalFuelCapacityLitres')!;
    expect(capacity.disagreement).toBe(false);
    expect(capacity.reason).toMatch(/2 configurations observed/);
    const catalog = commitImport(emptyCatalog(), validated, { strategy: 'upgrade' }, meta);
    const entry = catalog.entries[0];
    expect(entry.observations.filter((item) => item.characteristic.startsWith('externalFuel'))).toHaveLength(5);
    expect(entry.values.externalFuelCapacityLitres.conditions).toEqual({ externalFuel: 'One 200 L tank' });
    expect(entry.values.passengerCapacity.value).toBe(10);
    expect(entry.values.cargoCapacityKg.value).toBe(1200);
    expect(entry.values.payloadKg.value).toBe(500);

    const s = fixture({ cruisingKnots: 150 });
    const links = { fighter: entry.id };
    const preview = planCatalogApplication(s, catalog, { links });
    const changes = preview.targets[0].changes;
    // The combat radius was only documented for another configuration than the selected capacity: it is not applied.
    expect(changes.find((item) => item.key === 'externalFuelCombatRadiusKm')).toMatchObject({ action: 'Not applicable', note: expect.stringMatching(/different external fuel configuration/) });
    expect(changes.find((item) => item.key === 'externalFuelConfiguration')).toMatchObject({ action: 'Set', after: 'One 200 L tank' });
    const applied = applyCatalog(s, catalog, { links }).scenario.military.records.find((item) => item.id === 'fighter') as AircraftType;
    expect(applied.specs).toMatchObject({ externalFuelConfiguration: 'One 200 L tank', externalFuelCapacityLitres: 200, externalFuelRangeKm: 1500,
      passengerCapacity: 10, cargoCapacityKg: 1200, payloadKg: 500 });
    expect(applied.specs.externalFuelCombatRadiusKm).toBeUndefined();
  });
});

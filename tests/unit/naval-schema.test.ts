import { describe, expect, it } from 'vitest';
import { newScenario, parseScenario } from '../../packages/domain/model.js';
import { militaryRecordSchema, recordMetadata, type MilitaryRecord } from '../../packages/domain/military/schema.js';
import { aviationCapacity, effectiveShip } from '../../packages/domain/military/operations.js';
import { characteristicByKey, dictionaryRevision, researchCharacteristicsFor } from '../../packages/domain/catalog/dictionary.js';
import { researchJsonSchema, validateResearch } from '../../packages/domain/catalog/research.js';
import { commitImport, emptyCatalog } from '../../packages/domain/catalog/catalog.js';
import { applyCatalog, planCatalogApplication } from '../../packages/domain/catalog/apply.js';

type ShipClass = Extract<MilitaryRecord, { kind: 'ship-class' }>;
type Ship = Extract<MilitaryRecord, { kind: 'ship' }>;
const record = (kind: MilitaryRecord['kind'], id: string, fields: object) =>
  militaryRecordSchema.parse({ ...recordMetadata('create'), kind, id, name: 'Fictional ' + id, ...fields });
const issues = (result: ReturnType<typeof validateResearch>, level: 'error' | 'warning') => result.issues.filter((item) => item.level === level).map((item) => item.message);

describe('naval characteristic set', () => {
  it('requests exactly the 21 revised ship-class characteristics', () => {
    expect(dictionaryRevision).toBe(4);
    expect(researchCharacteristicsFor('ship-class').map((item) => item.key).sort()).toEqual([
      'category', 'crew', 'standardTonnes', 'lengthOverallMeters', 'maximumKnots', 'cruisingKnots', 'fuelCapacityTonnes', 'enduranceNmi',
      'fuelConsumptionTonnesPerHour', 'carrierCapable', 'aircraftCapacity', 'seaplaneCapacity', 'aviationFuelCapacityLitres', 'troopCapacity',
      'cargoTonnes', 'cargoVolumeM3', 'tankerCapacityTonnes', 'commissioningDate', 'armor', 'sensors', 'armamentNotes'].sort());
    expect(characteristicByKey.get('cargoVolumeM3')).toMatchObject({ unit: 'm3', type: 'number' });
    expect(characteristicByKey.get('commissioningDate')).toMatchObject({ type: 'date' });
    for (const key of ['fullLoadTonnes', 'fuelType']) expect(characteristicByKey.get(key)).toMatchObject({ retired: true, research: false, simulation: false });
    const schema = JSON.stringify(researchJsonSchema());
    expect(schema).toContain('tankerCapacityTonnes');
    expect(schema).not.toContain('"fullLoadTonnes"');
  });
});

describe('ship migration', () => {
  it('archives retired class and override values and keeps fuel inventories', () => {
    const shipClass = record('ship-class', 'old-class', { specs: { standardTonnes: 1500, fullLoadTonnes: 2000, fuelType: 'Oil', fuelCapacityTonnes: 400 } }) as ShipClass;
    expect(shipClass.specs).not.toHaveProperty('fullLoadTonnes');
    expect(shipClass.specs.archivedCharacteristics).toEqual({ fullLoadTonnes: { value: 2000 }, fuelType: { value: 'Oil' } });
    expect(militaryRecordSchema.parse(JSON.parse(JSON.stringify(shipClass)))).toEqual(shipClass);
    const ship = record('ship', 'old-ship', { templateId: 'old-class', position: { mode: 'independent', coordinates: [0, 0] }, overrides: { fuelType: 'Coal' },
      inventories: [{ resourceId: 'ship-fuel', resource: 'Ship fuel', unit: 't', quantity: 250, capacity: 400 }] }) as Ship;
    expect(ship.overrides.archivedCharacteristics).toEqual({ fuelType: { value: 'Coal' } });
    expect(ship.inventories).toEqual([expect.objectContaining({ resourceId: 'ship-fuel', quantity: 250, capacity: 400 })]);
  });
  it('lets a vessel override the class commissioning date and keeps seaplanes separate from carrier operations', () => {
    const tender = record('ship-class', 'tender', { specs: { commissioningDate: '1934-03-01', seaplaneCapacity: 12, carrierCapable: false } });
    const first = record('ship', 'first', { templateId: 'tender', position: { mode: 'independent', coordinates: [0, 0] } }) as Ship;
    const second = record('ship', 'second', { templateId: 'tender', position: { mode: 'independent', coordinates: [1, 0] }, overrides: { commissioningDate: '1936-07-15' } }) as Ship;
    expect(effectiveShip(first, tender).commissioningDate).toBe('1934-03-01');
    expect(effectiveShip(second, tender).commissioningDate).toBe('1936-07-15');
    // Seaplane slots only: no flight deck, so the capacity is the seaplane capacity.
    expect(aviationCapacity(first, new Map([['tender', tender]]))).toBe(12);
    expect(() => record('ship-class', 'bad', { specs: { commissioningDate: '1934' } })).toThrow();
  });
});

describe('naval research import and catalog application', () => {
  const dataset = (observations: object[], extra: object = {}) => ({ format: 'pacific-atlas-research', formatVersion: 1, datasetId: 'fictional-naval', title: 'Fictional',
    sources: [{ id: 'S1', citation: 'Fictional source' }], ...extra,
    entries: [{ catalogId: 'ship-class:fictional:oiler-class', entityType: 'ship-class', name: 'Fictional oiler class', observations }] });
  const reported = (characteristic: string, value: number | string, unit?: string) => ({ characteristic, value, ...(unit ? { unit } : {}), valueStatus: 'Reported', sourceIds: ['S1'], confidence: 'Medium' });

  it('validates the new fields, converts units and keeps Unknown distinct from zero', () => {
    const result = validateResearch(dataset([
      reported('lengthOverallMeters', 500, 'ft'), reported('cargoVolumeM3', 1000, 'cu ft'), reported('tankerCapacityTonnes', 8000, 'long ton'),
      reported('troopCapacity', 0, 'persons'), reported('commissioningDate', '1938-05-01'),
      { characteristic: 'aviationFuelCapacityLitres', value: null, valueStatus: 'Unknown', confidence: 'Low' },
      { characteristic: 'seaplaneCapacity', value: null, valueStatus: 'Not applicable', confidence: 'High' },
    ], { dictionaryRevision: 3 }));
    expect(issues(result, 'error')).toEqual([]);
    const obs = Object.fromEntries(result.entries[0].observations.map((item) => [item.characteristic, [item.valueStatus, item.canonical]]));
    expect(obs.lengthOverallMeters[1]).toBeCloseTo(152.4, 3);
    expect(obs.cargoVolumeM3[1]).toBeCloseTo(28.317, 3);
    expect(obs.tankerCapacityTonnes[1]).toBeCloseTo(8128.375, 2);
    expect(obs.troopCapacity).toEqual(['Reported', 0]);
    expect(obs.aviationFuelCapacityLitres).toEqual(['Unknown', null]);
    expect(obs.seaplaneCapacity).toEqual(['Not applicable', null]);
    expect(issues(validateResearch(dataset([reported('commissioningDate', '1938')])), 'error').join(' ')).toMatch(/must be a date/);
  });
  it('keeps older datasets recoverable: retired observations import as evidence with provenance and are never applied', () => {
    const old = validateResearch(dataset([reported('fullLoadTonnes', 12000, 't'), reported('fuelType', 'Oil'), reported('standardTonnes', 7000, 't')], { dictionaryRevision: 1 }));
    expect(issues(old, 'error')).toEqual([]);
    expect(issues(old, 'warning').join(' ')).toMatch(/revision 1; the current revision is 4/);
    expect(issues(old, 'warning').join(' ')).toMatch(/fullLoadTonnes is retired/);
    const catalog = commitImport(emptyCatalog(), old, { strategy: 'upgrade' }, { actor: 'Fictional administrator', at: '1941-12-01T00:00:00.000Z' });
    const entry = catalog.entries[0];
    expect(entry.observations.find((item) => item.characteristic === 'fullLoadTonnes')).toMatchObject({ sourceIds: ['S1'], datasetId: 'fictional-naval', canonical: 12000 });
    const s = parseScenario(JSON.parse(JSON.stringify({ ...newScenario('Fictional naval test'), military: { capacityPolicy: 'Warn', records: [
      record('ship-class', 'oiler', { specs: {} })] } })));
    const preview = planCatalogApplication(s, catalog, { links: { oiler: entry.id } });
    expect(preview.targets[0].changes.map((item) => item.key)).toEqual(['standardTonnes']);
    const applied = applyCatalog(s, catalog, { links: { oiler: entry.id } }).scenario.military.records[0] as ShipClass;
    expect(applied.specs).toMatchObject({ standardTonnes: 7000 });
    expect(applied.specs).not.toHaveProperty('fullLoadTonnes');
    expect(issues(validateResearch(dataset([], { dictionaryRevision: 9 })), 'error').join(' ')).toMatch(/newer than this application/);
  });
});

describe('naval capacity checks', () => {
  const military = (overrides: object, inventories: object[]) => ({ capacityPolicy: 'Warn' as const, records: [
    record('ship-class', 'oiler', { specs: { fuelCapacityTonnes: 1000, tankerCapacityTonnes: 8000, aviationFuelCapacityLitres: 20000, cargoTonnes: 500, ...overrides } }),
    record('ship', 'fictional-oiler', { templateId: 'oiler', position: { mode: 'independent', coordinates: [0, 0] }, inventories }),
  ] });
  it('counts tanker cargo with propulsion fuel and warns only above known design capacities', async () => {
    const { validateMilitary } = await import('../../packages/domain/military/operations.js');
    const row = (resourceId: string, unit: string, quantity: number) => ({ resourceId, resource: resourceId, unit, quantity });
    expect(validateMilitary(military({}, [row('ship-fuel', 't', 8500), row('aviation-fuel', 'L', 15000), row('general-supplies', 't', 400)]))).toEqual([]);
    const over = validateMilitary(military({}, [row('ship-fuel', 't', 9500), row('aviation-fuel', 'L', 25000), row('general-supplies', 't', 600)]));
    expect(over.join(' ')).toMatch(/fuel exceeds the class propulsion and tanker capacity/);
    expect(over.join(' ')).toMatch(/aviation fuel exceeds/);
    expect(over.join(' ')).toMatch(/general supplies exceed/);
    // Unknown capacities never produce a limit.
    expect(validateMilitary(military({ aviationFuelCapacityLitres: undefined, cargoTonnes: undefined }, [row('aviation-fuel', 'L', 99999), row('general-supplies', 't', 9999)]))).toEqual([]);
  });
});

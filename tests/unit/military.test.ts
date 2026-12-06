import { expect, test } from 'vitest';
import { inspectScenarioTopology } from '../../packages/domain/gis.js';
import { parseScenario } from '../../packages/domain/model.js';
import { parseCsv, importRows, prepareMilitaryImport, templatePackage } from '../../packages/domain/military/interchange.js';
import { effectiveShip, installRecord, removeMilitaryRecord, reposition, resolvePositions, validateMilitary } from '../../packages/domain/military/operations.js';
import { militarySandbox } from '../../packages/domain/military/sandbox.js';
import { recordMetadata } from '../../packages/domain/military/schema.js';
import { sandbox } from '../../packages/domain/sandbox.js';

test('Version 1 migration preserves geography and version 3 exports retain references', () => {
  const geography = { ...sandbox(), military: undefined };
  const imported = parseScenario({ ...geography, schemaVersion: 1 });
  expect(imported).toEqual({ ...geography, schemaVersion: 7, military: { records: [], capacityPolicy: 'Warn' }, campaign: imported.campaign, aviation: imported.aviation });
  expect(imported.campaign.regions[0]).toMatchObject({ isDefault: true, at: geography.campaignDate });
  const demo = militarySandbox();
  expect(parseScenario(JSON.parse(JSON.stringify(demo)))).toEqual(demo);
  const bad = { ...imported, features: [...imported.features, { ...imported.features[0], id: 'bad', name: 'Invalid ring',
    geometry: { type: 'Polygon', coordinates: [[[0, 0], [2, 2], [0, 2], [2, 0], [0, 0]]] } }] };
  expect(() => inspectScenarioTopology(parseScenario(bad))).toThrow(/Invalid ring/);
});

test('Physical resolution follows hosts and formations apart from the order of battle', () => {
  const { military } = militarySandbox();
  const before = resolvePositions(military.records);
  expect(before.get('tanager-one')).toEqual(before.get('kelp'));
  expect(before.get('tanager-two')).toEqual(before.get('signal-field'));
  expect(before.get('morning')).not.toEqual(before.get('sundial'));
  const updated = reposition(military, 'survey-group', [179.999, 18]);
  const after = resolvePositions(updated.records);
  expect(after.get('kelp')).toEqual([179.999, 18]);
  expect(after.get('tanager-one')).toEqual(after.get('kelp'));
  expect(after.get('petrel')?.[0]).toBeLessThan(-179);
  expect(updated.records.find((record) => record.id === 'kelp')).toBe(military.records.find((record) => record.id === 'kelp'));
});

test('Rejects cycles, unknown commands, incompatible hosts and invalid inventories', () => {
  const { military } = militarySandbox();
  const record = (id: string) => military.records.find((item) => item.id === id)!;
  expect(() => installRecord(military, { ...record('sundial'), parentId: 'morning' })).toThrow(/Organizational cycle/);
  expect(() => installRecord(military, { ...record('island-command'), commandId: 'missing' })).toThrow(/invalid command/);
  // A ship without aviation facilities carries an air unit as cargo instead of operating it.
  expect(() => installRecord(military, { ...record('tanager-one'), position: { mode: 'hosted', hostId: 'petrel' } })).not.toThrow();
  expect(() => installRecord(military, { ...record('kelp'), inventories: [{ resource: 'Fuel', unit: 't', quantity: 2, capacity: 1 }] })).toThrow(/exceeds capacity/);
  const overcrowded = installRecord(military, { ...record('tanager-two'), presentAircraft: 24 });
  expect(validateMilitary(overcrowded).some((warning) => warning.includes('exceed the host capacity'))).toBe(true);
  expect(() => validateMilitary({ ...overcrowded, capacityPolicy: 'Enforce' })).toThrow(/exceed the host capacity/);
});

test('Template overrides are separate from state and deletion detaches hosts at their coordinates', () => {
  const { military } = militarySandbox();
  const ship = military.records.filter((item) => item.kind === 'ship').find((item) => item.id === 'kelp')!;
  const template = military.records.find((item) => item.id === 'kelp-class');
  expect(effectiveShip({ ...ship, overrides: { aircraftCapacity: 30 } }, template).aircraftCapacity).toBe(30);
  expect(() => removeMilitaryRecord(military, 'kelp-class')).toThrow(/still in use/);
  const deleted = removeMilitaryRecord(military, ship.id);
  const air = deleted.records.filter((record) => record.kind === 'air').find((record) => record.id === 'tanager-one');
  expect(air?.position).toEqual({ mode: 'independent', coordinates: [132, 18] });
  const reassigned = removeMilitaryRecord(military, 'island-command', 'coast-command');
  expect(reassigned.records.find((record) => record.id === 'tanager-one')).toHaveProperty('commandId', 'coast-command');
});

test('Previews imports with quoted CSV, template packages, name resolution and duplicate protection', () => {
  const { military } = militarySandbox();
  expect(parseCsv('name,notes\r\n"Survey, One","Line\nTwo"\r\n').rows).toEqual([['Survey, One', 'Line\nTwo']]);
  const templates = prepareMilitaryImport({ records: [], capacityPolicy: 'Warn' }, importRows(templatePackage(military.records)), true);
  expect(templates.count).toBe(5);
  const operation = prepareMilitaryImport(military, [{ kind: 'ship', name: 'Survey Ship', factionId: 'Lantern Islands',
    templateId: 'Kelp class', position: { mode: 'formation-relative', formationId: 'Seaward Group' } }], true);
  expect(operation.state.records.at(-1)).toMatchObject({ templateId: 'kelp-class', factionId: 'lantern' });
  expect(() => prepareMilitaryImport(military, [{ ...recordMetadata('import'), id: 'kelp', name: 'Collision', kind: 'ship' }], false)).toThrow(/existing record/);
});

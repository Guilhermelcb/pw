import { expect, test } from 'vitest';
import { applyLayout, attachPhysical, detachPhysical, layoutPreview, recenterFormation, rotateFormation } from '../../packages/domain/military/arrangements.js';
import { describeTransaction } from '../../packages/domain/military/journal.js';
import { prepareMilitaryImport } from '../../packages/domain/military/interchange.js';
import { ancestry, assignMany, descendants, duplicateFormation, movementSubject, organizationIndex } from '../../packages/domain/military/organization.js';
import { installRecord, reposition, validateMilitary } from '../../packages/domain/military/operations.js';
import { geographicOffset, resolvePoses } from '../../packages/domain/military/positions.js';
import { representation, defaultZoomProfile } from '../../packages/domain/military/representation.js';
import { formationSandbox, militarySandbox } from '../../packages/domain/military/sandbox.js';
import { aggregateFormation, aircraftStrength, fuelQuantity } from '../../packages/domain/military/statistics.js';
import { parseScenario } from '../../packages/domain/model.js';

test('Independent administrative, operational and physical graphs survive batch assignments and structure copies', () => {
  const { military } = formationSandbox();
  expect(ancestry('far-post', military.records, 'Administrative')).toHaveLength(6);
  expect(ancestry('kelp', military.records, 'Operational').map((record) => record.id)).toEqual(['shoal-fleet', 'kelp']);
  const next = assignMany(military, ['kelp', 'petrel'], 'Command', 'coast-command');
  expect(next.records.find((record) => record.id === 'kelp')).toMatchObject({ parentId: 'survey-group', operationalId: 'shoal-fleet', commandId: 'coast-command' });
  expect(resolvePoses(next.records).get('kelp')).toEqual(resolvePoses(military.records).get('kelp'));
  expect(() => assignMany(military, ['lantern-army', 'morning'], 'Administrative', 'far-post')).toThrow(/cycle/);
  expect(() => assignMany({ ...military, settings: { organization: 'Enforce' } }, ['kelp'], 'Administrative', 'sundial')).toThrow(/organization policy/);
  const copy = duplicateFormation(military, 'survey-group', 'structure');
  expect(descendants(copy.id, organizationIndex(copy.state.records).children('Administrative')).every((item) => item.kind !== 'ship')).toBe(true);
  expect(movementSubject(military.records, 'sundial').independentSubordinates).toContain('far-post');
});

test('Local offsets rotate through cardinal headings while geographic offsets stay fixed', () => {
  const { military } = militarySandbox();
  const zero = rotateFormation(attachPhysical(military, 'kelp', 'survey-group', 'formation-local', { forward: 1500, starboard: 0 }), 'survey-group', 0);
  const geographic = resolvePoses(zero.records).get('petrel')!;
  for (const [heading, east, north] of [[0, 0, 1500], [90, 1500, 0], [180, 0, -1500], [270, -1500, 0]]) {
    const rotated = rotateFormation(zero, 'survey-group', heading);
    const poses = resolvePoses(rotated.records);
    const delta = geographicOffset(poses.get('survey-group')!.coordinates, poses.get('kelp')!.coordinates);
    expect(delta.east).toBeCloseTo(east, 3);
    expect(delta.north).toBeCloseTo(north, 3);
    expect(poses.get('petrel')?.coordinates).toEqual(geographic.coordinates);
    expect(poses.get('tanager-one')?.coordinates).toEqual(poses.get('kelp')?.coordinates);
  }
});

test('Transfer across the Date Line, recenter and detach preserve identified member poses', () => {
  const { military } = formationSandbox();
  const before = resolvePoses(military.records);
  expect(before.get('sounding-group')?.heading).toBe(53);
  const transferred = attachPhysical(military, 'petrel', 'shoal-fleet', 'formation-local');
  const centered = recenterFormation(transferred, 'shoal-fleet', [-179.99, 18.1]);
  const detached = detachPhysical(centered, 'petrel');
  const after = resolvePoses(detached.records).get('petrel')!;
  expect(after.heading).toBe(before.get('petrel')!.heading);
  expect(geographicOffset(before.get('petrel')!.coordinates, after.coordinates).distance).toBeLessThan(0.001);
  expect(detached.records.find((item) => item.id === 'petrel')).toMatchObject({ parentId: 'survey-group', position: { mode: 'independent' } });
  const dateLine = attachPhysical(centered, 'petrel', 'shoal-fleet', 'geographic', { east: -3000, north: 0 });
  expect(resolvePoses(dateLine.records).get('petrel')!.coordinates[0]).toBeGreaterThan(179.9);
});

test('Semantic zoom keeps dispersed ground units and uses one geographic representation per unit', () => {
  const { military } = formationSandbox();
  const strategic = representation(military.records, { zoom: 3 });
  expect(strategic.hidden.get('kelp')).toBe('survey-group');
  expect(strategic.markers.get('survey-group')!.represented).toBeGreaterThan(1);
  const tactical = representation(military.records, { zoom: 13 });
  expect(tactical.markers.has('kelp')).toBe(true);
  const expanded = representation(military.records, { zoom: 3, overrides: new Map([['survey-group', 'one']]) });
  expect(expanded.markers.has('kelp')).toBe(true);
  expect(expanded.markers.has('tanager-one')).toBe(false);
  const collapsed = representation(military.records, { zoom: 13, overrides: new Map([['survey-group', 'collapse']]) });
  expect(collapsed.markers.has('kelp')).toBe(false);
  const admin = representation(military.records, { zoom: 3, profile: { ...defaultZoomProfile, perspective: 'Administrative' } });
  expect(admin.markers.has('far-post')).toBe(true);
  expect([...admin.markers.keys()].every((id) => !admin.hidden.has(id))).toBe(true);
  const transferred = attachPhysical(military, 'petrel', 'shoal-fleet', 'formation-local');
  const separate = representation(transferred.records, { zoom: 3, profile: { ...defaultZoomProfile, perspective: 'Administrative' } });
  expect(separate.markers.has('petrel')).toBe(true);
  expect(separate.hidden.get('kelp')).toBe('survey-group');
  const configured = representation(military.records, { zoom: 4, profile: { ...defaultZoomProfile, thresholds: { 'kind:ship': 4 } } });
  expect(configured.markers.has('kelp')).toBe(true);
});

test('Reported strength stays separate, aircraft conflicts survive and fuel migration keeps one authority', () => {
  const legacy = militarySandbox();
  const input = { ...legacy, schemaVersion: 2, military: { ...legacy.military, records: legacy.military.records.map((record) => {
    if (record.kind === 'ship' && record.id === 'kelp') return { ...record, fuelTonnes: 30,
      inventories: [{ resource: 'Fuel', quantity: 20000, unit: 'kg' }] };
    if (record.kind === 'air' && record.id === 'tanager-one') return { ...record, compositionComplete: true, presentAircraft: 8,
      aircraft: [{ templateId: 'tanager-type', present: 5, operational: 3, damaged: 2 }] };
    return record;
  }) } };
  const migrated = parseScenario(input);
  const ship = migrated.military.records.filter((record) => record.kind === 'ship').find((record) => record.id === 'kelp')!;
  expect(ship.fuelTonnes).toBeUndefined();
  expect(fuelQuantity(ship.inventories[0])).toBe(20);
  expect(ship.fuelReview?.formerFuelTonnes).toBe(30);
  expect(ship.position).toMatchObject({ frame: 'geographic' });
  expect(resolvePoses(migrated.military.records).get('petrel')).toEqual(resolvePoses(legacy.military.records).get('petrel'));
  const air = migrated.military.records.filter((record) => record.kind === 'air').find((record) => record.id === 'tanager-one')!;
  expect(aircraftStrength(air).present).toMatchObject({ value: 5, reported: 8, conflict: true });
  expect(validateMilitary(migrated.military)).toContainEqual(expect.stringMatching(/composition totals differ/));
  const root = migrated.military.records.find((record) => record.id === 'sundial')!;
  const subtotal = aggregateFormation([root, ...descendants(root.id, organizationIndex(migrated.military.records).children('Administrative'))]);
  expect(subtotal.personnel).toBeUndefined();
  expect(subtotal.reportedGround).toBe(0);
});

test('Imports match reference kinds, remap skipped package IDs, and separate update strategies', () => {
  const { military } = militarySandbox();
  const state = installRecord(military, { ...military.records.find((item) => item.id === 'kelp-class'),
    sourceId: 'source-1', source: 'Registry' });
  const preview = prepareMilitaryImport(state, [
    { kind: 'ship-class', id: 'remote-class', name: 'Kelp class', sourceId: 'source-1', source: 'Registry' },
    { kind: 'faction', id: 'same-name', name: 'Kelp class' },
    { kind: 'ship', id: 'first', name: 'First ship', templateId: 'remote-class', position: { mode: 'independent', coordinates: [12, 12] } },
    { kind: 'ship', id: 'second', name: 'Second ship', templateId: 'Kelp class', position: { mode: 'independent', coordinates: [13, 12] } },
  ], true);
  expect(preview.remapped).toEqual([['remote-class', 'kelp-class']]);
  expect(preview.state.records.slice(-2).map((record) => 'templateId' in record ? record.templateId : undefined)).toEqual(['kelp-class', 'kelp-class']);
  const updated = prepareMilitaryImport(state, [{ kind: 'ship-class', id: 'kelp-class', name: 'Updated class' }], 'update-templates');
  expect(updated).toMatchObject({ updated: 1, created: 0 });
  expect(updated.state.records.at(-1)).toMatchObject({ name: 'Updated class', specs: { carrierCapable: true } });
});

test('Journal records changes rather than derived follower poses', () => {
  const scenario = formationSandbox();
  const next = reposition(scenario.military, 'survey-group', [133, 19]);
  const event = describeTransaction(scenario.military, next, { scenarioId: scenario.id, campaignDate: scenario.campaignDate });
  expect(event).toMatchObject({ type: 'Reposition', changes: [{ recordId: 'survey-group' }] });
  expect(event?.changes[0].fields.position).toMatchObject({ after: { coordinates: [133, 19] } });
});

test('Named layout preview and application use the same positions and preserve assignments', () => {
  const { military } = formationSandbox();
  const layout = military.settings!.layouts![0];
  const preview = layoutPreview(military, 'survey-group', layout);
  const next = applyLayout(military, 'survey-group', layout);
  for (const { member, slot } of preview) {
    const after = next.records.find((record) => record.id === member.id);
    expect(after).toMatchObject({ parentId: 'survey-group', position: { frame: 'formation-local',
      offsetMeters: { forward: slot.forward, starboard: slot.starboard } } });
  }
  expect(() => applyLayout(military, 'survey-group', { ...layout, positions: layout.positions.slice(0, 1) })).toThrow(/position for each/);
});

import { expect, test } from 'vitest';
import { detachPhysical } from '../../packages/domain/military/arrangements.js';
import { demoMilitary, demoSource } from '../../packages/domain/military/demo.js';
import { aviationCapacity, reposition, validateMilitary } from '../../packages/domain/military/operations.js';
import { descendants, organizationIndex } from '../../packages/domain/military/organization.js';
import { geographicOffset, resolvePoses } from '../../packages/domain/military/positions.js';
import { aggregateFormation, hierarchicalStrength } from '../../packages/domain/military/statistics.js';
import { parseScenario } from '../../packages/domain/model.js';
import { sandbox } from '../../packages/domain/sandbox.js';

const kinds = (records: { kind: string }[]) => records.map((record) => record.kind);

test('The default scenario seeds a fictional order of battle that is labeled as demonstration data', () => {
  const scenario = sandbox();
  expect(scenario.description).toMatch(/demonstration data, not historical/);
  expect(scenario.military.records.length).toBeGreaterThan(40);
  for (const record of scenario.military.records) {
    expect(record.source).toBe(demoSource);
    expect(record.id.startsWith('demo-')).toBe(true);
  }
  expect(validateMilitary(scenario.military)).toEqual([]);
  // The seed round-trips through the portable format without changes.
  expect(JSON.parse(JSON.stringify(parseScenario(JSON.parse(JSON.stringify(scenario)))))).toEqual(JSON.parse(JSON.stringify(scenario)));
});

test('The demo division nests regiments and template-based battalions in both the administrative and physical graphs', () => {
  const { records } = demoMilitary();
  const index = organizationIndex(records);
  const regiments = index.children('Administrative').get('demo-division')!;
  expect(regiments.map((record) => record.id).sort()).toEqual(['demo-regiment-11', 'demo-regiment-12', 'demo-regiment-13']);
  const battalions = regiments.flatMap((regiment) => index.children('Administrative').get(regiment.id) ?? []);
  expect(battalions).toHaveLength(8);
  for (const battalion of battalions) {
    expect(battalion).toMatchObject({ kind: 'ground', echelon: 'Battalion', position: { mode: 'formation-relative', formationId: (battalion as { parentId: string }).parentId } });
    expect(index.byId.get((battalion as { templateId: string }).templateId)?.kind).toBe('ground-template');
  }
  expect(descendants('demo-division', index.physical)).toHaveLength(11);
  const strength = hierarchicalStrength(index.byId.get('demo-division')!, index.children('Administrative'));
  expect(strength.personnel).toBe(5756);
  expect(strength.equipment.get('demo-field-gun')).toBe(24);
  expect(aggregateFormation(records).equipment.get('demo-light-truck')).toBe(2 * 34 + 6 * 22);
});

test('The demo fleet holds task forces of ships, and carriers host squadrons within capacity', () => {
  const { records } = demoMilitary();
  const index = organizationIndex(records);
  const taskForces = index.children('Administrative').get('demo-fleet')!;
  expect(kinds(taskForces)).toEqual(['naval', 'naval', 'naval']);
  for (const taskForce of taskForces) {
    const ships = index.children('Administrative').get(taskForce.id)!;
    expect(ships.length).toBeGreaterThan(1);
    expect(ships.every((ship) => ship.kind === 'ship' && index.physical.get(taskForce.id)!.includes(ship))).toBe(true);
  }
  for (const carrier of ['demo-aster', 'demo-bellflower']) {
    const squadrons = index.children('Hosted').get(carrier)!;
    expect(kinds(squadrons)).toEqual(['air', 'air']);
    const present = aggregateFormation(squadrons).aircraft!;
    expect(present).toBeLessThanOrEqual(aviationCapacity(index.byId.get(carrier)!, index.byId)!);
  }
  const poses = resolvePoses(records);
  expect(poses.get('demo-vf-1')).toEqual(poses.get('demo-aster'));
  expect(poses.get('demo-aster')?.heading).toBe(70);
  const installations = records.filter((record) => record.kind === 'installation');
  expect(installations).toHaveLength(4);
  expect(index.children('Hosted').get('demo-valley-field')?.map((record) => record.id)).toEqual(['demo-vp-1']);
});

test('The demo fleet keeps its formation when moved across the antimeridian and after a detach', () => {
  const military = demoMilitary();
  const before = resolvePoses(military.records);
  const moved = reposition(military, 'demo-fleet', [179.99, 16.9]);
  const after = resolvePoses(moved.records);
  const east = after.get('demo-tf-32')!.coordinates[0];
  expect(east).toBeGreaterThanOrEqual(-180);
  expect(east).toBeLessThan(0);
  for (const id of ['demo-tf-31', 'demo-tf-32', 'demo-tf-33', 'demo-bastion', 'demo-wellspring']) {
    const original = geographicOffset(before.get('demo-fleet')!.coordinates, before.get(id)!.coordinates);
    const wrapped = geographicOffset(after.get('demo-fleet')!.coordinates, after.get(id)!.coordinates);
    expect(wrapped.east).toBeCloseTo(original.east, -1);
    expect(wrapped.north).toBeCloseTo(original.north, -1);
  }
  const detached = detachPhysical(moved, 'demo-rook');
  expect(resolvePoses(detached.records).get('demo-rook')).toEqual(after.get('demo-rook'));
  expect(validateMilitary(detached)).toEqual([]);
});

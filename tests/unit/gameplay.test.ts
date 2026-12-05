import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseScenario, type Scenario } from '../../packages/domain/model.js';
import { applyGameplayPackage, gameplaySummary, removeGameplayPackage, tagOf } from '../../packages/domain/military/gameplay.js';
import { applyBulk, previewBulk, resolveSelection } from '../../packages/domain/military/bulk.js';
import { profileFor } from '../../packages/domain/mobility/evaluate.js';
import { performance } from '../../packages/domain/aviation/characteristics.js';
import { airfieldOf } from '../../packages/domain/aviation/characteristics.js';
import { resourceState, entityIndex } from '../../packages/domain/resources/catalog.js';
import type { MilitaryRecord } from '../../packages/domain/military/schema.js';

const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const original = parseScenario(read('../../scenarios/japan-oob/japan-1941-12-08.scenario.json'));
const pkg = read('../../scenarios/japan-oob/provisional-gameplay.json');
// Counts follow the source roster, which grows as more of the December 1941 order of battle is imported.
const sourceCount = original.military.records.length;
const aircraftTypes = original.military.records.filter((item) => item.kind === 'aircraft-type').length;
const sourceFields = (s: Scenario) => s.military.records.filter((item) => item.kind === 'ground' || item.kind === 'air')
  .map((item) => item.kind === 'ground' ? [item.id, item.strength, item.equipment, item.reportedEquipment]
    : [item.id, item.aircraft.map((row) => [row.templateId, row.present, row.authorized, row.quantity])]);

describe('provisional gameplay package', () => {
  const configured = parseScenario(JSON.parse(JSON.stringify(applyGameplayPackage(original, pkg))));
  const index = entityIndex(configured.military.records);

  it('configures every unit from reusable templates without changing source quantities', () => {
    expect(original.military.records.filter((item) => !item.id.startsWith('gameplay:'))).toHaveLength(sourceCount);
    expect(sourceFields(configured)).toEqual(sourceFields(original));
    const ground = configured.military.records.filter((item) => item.kind === 'ground');
    expect(ground.every((item) => item.templateId?.startsWith('gameplay:') && !item.mobilityProfileId)).toBe(true);
    expect(ground.every((item) => profileFor(configured.mobility, item, index)?.profile?.status === 'Provisional')).toBe(true);
    const templates = configured.military.records.filter((item) => tagOf(item)?.created);
    expect(templates.length).toBe(7);
    expect(templates.every((item) => item.name.includes('provisional gameplay value'))).toBe(true);
    const division = ground.find((item) => item.echelon === 'Division' && item.role === 'Ground')!;
    expect(resourceState(division, 'general-supplies', index, configured.military.settings)).toMatchObject({ quantity: 900, capacity: 900, reserve: 150 });
  });

  it('fills unknown aircraft values, aircraft availability and airfield capabilities, marked provisional', () => {
    const types = configured.military.records.filter((item): item is Extract<MilitaryRecord, { kind: 'aircraft-type' }> => item.kind === 'aircraft-type');
    expect(types).toHaveLength(aircraftTypes);
    // The package covers the Army aviation types. Navy and Allied types added with the joint roster have no package values yet.
    const covered = types.filter((type) => pkg.aircraft.types.some((item: { match: string }) => type.name.startsWith(item.match)));
    expect(covered.length).toBeGreaterThanOrEqual(22);
    for (const type of covered) {
      const perf = performance(type);
      expect(perf.cruisingKnots.value, type.name).toBeGreaterThan(0);
      expect(perf.cruisingKnots.provisional || perf.cruisingKnots.source === 'Type').toBe(true);
      expect(perf.enduranceHours.value).toBeGreaterThan(0);
    }
    const air = configured.military.records.filter((item) => item.kind === 'air');
    expect(air.flatMap((item) => item.kind === 'air' ? item.aircraft : []).every((row) => row.operational === Math.floor((row.present ?? 0) * 0.8))).toBe(true);
    const bases = configured.military.records.filter((item) => item.kind === 'installation');
    for (const base of bases) {
      if (base.kind !== 'installation') continue;
      expect(airfieldOf(base, index)).toMatchObject({ runwayMeters: 1200, launchPerHour: 24, condition: 'Operational' });
      expect(resourceState(base, 'aviation-fuel', index, configured.military.settings)?.quantity).toBe(400000);
    }
  });

  it('is replaced in place: configuration changes, campaign state stays unless reset', () => {
    const division = configured.military.records.find((item) => item.kind === 'ground' && item.echelon === 'Division')!;
    // Campaign state: consumption lowered a quantity and an airfield was damaged.
    const played = structuredClone(configured);
    const unit = played.military.records.find((item) => item.id === division.id)!;
    if (unit.kind === 'ground') unit.inventories = unit.inventories.map((row) => row.resourceId === 'general-supplies' ? { ...row, quantity: 400 } : row);
    const base = played.military.records.find((item) => item.kind === 'installation')!;
    if (base.kind === 'installation') base.capabilities[0].airfieldCondition = 'Damaged';
    const revised = { ...pkg, version: '2', groundTemplates: pkg.groundTemplates.map((item: { id: string; resourceProfile: { capacities: { capacity: number }[] } }) =>
      item.id === 'division' ? { ...item, resourceProfile: { ...item.resourceProfile, capacities: item.resourceProfile.capacities.map((row) => ({ ...row, capacity: row.capacity * 2 })) } } : item) };
    const replaced = parseScenario(JSON.parse(JSON.stringify(applyGameplayPackage(played, revised))));
    const after = replaced.military.records.find((item) => item.id === division.id)!;
    const idx = entityIndex(replaced.military.records);
    expect(after.kind === 'ground' && resourceState(after, 'general-supplies', idx, replaced.military.settings)).toMatchObject({ quantity: 400, capacity: 1800 });
    expect(gameplaySummary(replaced).package).toEqual({ id: 'japan-1941-provisional', version: '2' });
    const damaged = replaced.military.records.find((item) => item.id === base.id)!;
    expect(damaged.kind === 'installation' && airfieldOf(damaged, idx)?.condition).toBe('Damaged');
    expect(replaced.military.records.length).toBe(configured.military.records.length);

    const reset = applyGameplayPackage(played, revised, { resetState: true });
    const fresh = reset.military.records.find((item) => item.id === division.id)!;
    expect(fresh.kind === 'ground' && fresh.inventories.find((row) => row.resourceId === 'general-supplies')?.quantity).toBe(900);

    const removed = parseScenario(JSON.parse(JSON.stringify(removeGameplayPackage(configured, { resetState: true }))));
    expect(removed.military.records).toHaveLength(sourceCount);
    expect(removed.mobility.profiles.map((item) => item.id)).toEqual(original.mobility.profiles.map((item) => item.id));
    expect(sourceFields(removed)).toEqual(sourceFields(original));
  });
});

describe('bulk administrative operations', () => {
  const s = parseScenario(JSON.parse(JSON.stringify(applyGameplayPackage(original, pkg))));
  const division = s.military.records.find((item) => item.kind === 'ground' && item.echelon === 'Division' &&
    s.military.records.some((child) => 'parentId' in child && child.parentId === item.id))!;

  it('distinguishes organizational descendants from physically attached participants', () => {
    const organizational = resolveSelection(s.military, { ids: [], branches: [{ rootId: division.id, relation: 'Organizational', perspective: 'Administrative', includeRoot: true }] });
    const physical = resolveSelection(s.military, { ids: [], branches: [{ rootId: division.id, relation: 'Physical', perspective: 'Administrative', includeRoot: false }] });
    expect(organizational.size).toBeGreaterThan(1);
    for (const id of physical.keys()) {
      const record = s.military.records.find((item) => item.id === id)!;
      expect('position' in record && record.position.mode !== 'independent').toBe(true);
    }
  });

  it('previews affected records, applies atomically, journals and rejects stale previews', () => {
    const request = { selection: { ids: [], filter: { kinds: ['ground'], echelons: ['Division'] }, branches: [] },
      change: { status: 'Limited' as const, inventories: [{ resourceId: 'general-supplies', mode: 'set' as const, quantity: 500 }] }, reason: 'Test bulk edit' };
    const divisions = s.military.records.filter((item) => item.kind === 'ground' && item.echelon === 'Division').length;
    const preview = previewBulk(s.military, request);
    expect(divisions).toBeGreaterThan(1);
    expect(preview.affected).toBe(divisions);
    expect(preview.rows[0].fields.status).toEqual({ before: 'Available', after: 'Limited' });
    const { scenario } = applyBulk(s, { ...request, basis: preview.basis });
    expect(scenario.journal.at(-1)?.summary).toMatch(new RegExp('^Bulk edit · ' + divisions + ' records'));
    expect(scenario.journal.at(-1)?.changes).toHaveLength(divisions);
    expect(() => parseScenario(JSON.parse(JSON.stringify(scenario)))).not.toThrow();
    // A record edited after the preview makes the preview stale.
    const edited = structuredClone(s);
    const target = edited.military.records.find((item) => item.id === preview.rows[0].id)!;
    target.revision = 'changed';
    expect(() => applyBulk(edited, { ...request, basis: preview.basis })).toThrow(/changed after the preview/);
    // Invalid requests change nothing.
    expect(() => previewBulk(s.military, { ...request, change: { templateId: 'missing' } })).toThrow(/ground template/);
    expect(() => previewBulk(s.military, { ...request, change: { parentId: request.selection.filter.kinds[0] } })).toThrow();
  });

  it('skips records a change does not apply to and reports why', () => {
    const preview = previewBulk(s.military, { selection: { ids: [division.id, s.military.records.find((item) => item.kind === 'air')!.id], branches: [] },
      change: { mobilityProfileId: s.mobility.profiles.find((item) => item.id.startsWith('gameplay:'))!.id } }, s.mobility.profiles.map((item) => item.id));
    expect(preview.affected).toBe(1);
    expect(preview.rows.find((row) => row.kind === 'air')?.skipped).toMatch(/ground units/);
  });

  it('rejects organizational cycles', () => {
    const child = s.military.records.find((item) => 'parentId' in item && item.parentId === division.id)!;
    expect(() => previewBulk(s.military, { selection: { ids: [division.id], branches: [] }, change: { parentId: child.id } })).toThrow(/cycle/);
  });
});

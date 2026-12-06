import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, test } from 'vitest';
import { parseScenario, type Scenario } from '../../packages/domain/model.js';
import { validateMilitary } from '../../packages/domain/military/operations.js';
import { attachPhysical, detachPhysical } from '../../packages/domain/military/arrangements.js';
import { descendants, organizationIndex } from '../../packages/domain/military/organization.js';
import { applyOffset, resolvePoses } from '../../packages/domain/military/positions.js';
import { syncSubjectClocks, subjectTime } from '../../packages/domain/campaign/clocks.js';
import { commitCampaignAdvance, previewCampaignAdvance } from '../../packages/domain/campaign/advance.js';
import { editWaypoints, newOrder, saveOrder, validateOrder } from '../../packages/domain/movement/orders.js';
import { assessRouteStreamed } from '../../packages/domain/terrain/analysis.js';
import { saveMission, validateMission } from '../../packages/domain/aviation/admin.js';
import { resourceOutlook } from '../../packages/domain/resources/admin.js';
import { branchScenario } from '../../packages/domain/movement/history.js';
import { LocalRepository } from '../../packages/persistence/repository.js';
import type { MilitaryRecord } from '../../packages/domain/military/schema.js';

/**
 * Acceptance checks against the actual Japan 1941 scenario. Every destructive step works on a parsed copy; the
 * authoritative source quantities are compared before and after and must never change.
 */
const path = new URL('../../scenarios/japan-oob/japan-1941-12-08.scenario.json', import.meta.url);
const original = readFileSync(path, 'utf8');
const load = () => parseScenario(JSON.parse(original));
const env = { sources: [] };
const fifthDivision = 'japan-oob-1941:922527601:row:618';
const byName = (s: Scenario, name: string) => s.military.records.find((item) => item.name === name)!;
const sourceQuantities = (s: Scenario) => JSON.stringify(s.military.records.map((item) => [item.id, item.additional.sourceRows]));

let s: Scenario;
beforeAll(() => { s = load(); });

describe('Japan 1941 scenario acceptance', () => {
  test('loads all five factions and retains the original Japanese Army and air roster', () => {
    expect(new Set(s.military.records.filter((item) => item.kind === 'faction').map((item) => item.name))).toEqual(
      new Set(['Empire of Japan', 'Republic of China', 'British Commonwealth', 'Netherlands', 'United States']));
    const japaneseArmyAndAir = s.military.records.filter((item) => item.id.startsWith('japan-oob-1941:'));
    expect(japaneseArmyAndAir).toHaveLength(832);
    const counts: Record<string, number> = {};
    for (const item of japaneseArmyAndAir) counts[item.kind] = (counts[item.kind] ?? 0) + 1;
    expect(counts).toMatchObject({ ground: 618, air: 90, installation: 39, 'aircraft-type': 22, command: 58 });
    const warnings = validateMilitary({ ...s.military, records: japaneseArmyAndAir });
    expect(warnings).toHaveLength(8);
    expect(warnings.every((item) => /present aircraft are unknown/.test(item))).toBe(true);
    expect(resolvePoses(s.military.records).size).toBeGreaterThanOrEqual(618 + 90 + 39);
  });

  test('browses the administrative hierarchy and keeps hosted aviation with its airbase', () => {
    const index = organizationIndex(s.military.records);
    const administrative = descendants(fifthDivision, index.children('Administrative'));
    expect(administrative.length).toBeGreaterThan(0);
    const air = byName(s, '64th Sentai') as Extract<MilitaryRecord, { kind: 'air' }>;
    expect(air.position.mode).toBe('hosted');
    const poses = resolvePoses(s.military.records);
    expect(poses.get(air.id)!.coordinates).toEqual(poses.get((air.position as { hostId: string }).hostId)!.coordinates);
  });

  test('detaches and reattaches a physically attached unit without losing its position or simulated time', () => {
    const unit = s.military.records.find((item) => 'position' in item && item.position.mode === 'formation-relative')!;
    const before = resolvePoses(s.military.records).get(unit.id)!.coordinates;
    const detached = { ...s, military: detachPhysical(s.military, unit.id) };
    detached.campaign = syncSubjectClocks(s, detached);
    expect(resolvePoses(detached.military.records).get(unit.id)!.coordinates[0]).toBeCloseTo(before[0], 6);
    expect(subjectTime(detached, unit.id)).toBe(s.campaignDate);
    const formation = (unit as { position: { formationId: string } }).position.formationId;
    const attached = { ...detached, military: attachPhysical(detached.military, unit.id, formation, 'geographic') };
    attached.campaign = syncSubjectClocks(detached, attached);
    expect(attached.campaign.subjects.some((row) => row.subjectId === unit.id)).toBe(false);
    expect(resolvePoses(attached.military.records).get(unit.id)!.coordinates[1]).toBeCloseTo(before[1], 6);
  });

  test('prepares ground movement; road and railway legs need traced infrastructure the scenario does not contain', async () => {
    const order = newOrder(s, fifthDivision);
    const start = order.waypoints[0];
    const target = { id: 'acceptance-target', coordinates: applyOffset(start.coordinates, 20_000, 90) };
    for (const mode of ['road', 'railway']) {
      const issues = validateOrder(s, editWaypoints(order, [start, target], mode));
      expect(issues.map((item) => item.code)).toContain('trace-required');
    }
    expect(s.features.filter((item) => item.layerId)).toHaveLength(0);
    const offRoad = editWaypoints(order, [start, target], 'off-road');
    expect(validateOrder(s, offRoad).filter((item) => item.severity === 'error')).toEqual([]);
    const ready = saveOrder(s, offRoad, 'Ready');
    expect(ready.status).toBe('Ready');
    const assessment = await assessRouteStreamed({ ...s, orders: [ready] }, ready, env);
    expect(assessment.orderId).toBe(ready.id);
  });

  test('prepares an air mission and reports the characteristics that block validation', () => {
    const air = byName(s, '64th Sentai') as Extract<MilitaryRecord, { kind: 'air' }>;
    const hostId = (air.position as { hostId: string }).hostId;
    const host = resolvePoses(s.military.records).get(hostId)!.coordinates;
    const input = { name: 'Acceptance patrol', type: 'Patrol' as const, originId: hostId, recoveryId: hostId, departureAt: '1941-12-08T02:00:00.000Z',
      waypoints: [applyOffset(host, 100_000, 45)], allocations: [{ unitId: air.id, templateId: air.aircraft[0].templateId, quantity: 4 }], timeOnStationMinutes: 30 };
    const { scenario, mission } = saveMission(s, input);
    const blocked = validateMission(scenario, mission.id).review;
    expect(blocked.errors).toEqual(['Enter a mission speed: the cruise speed of the aircraft is unknown.']);
    expect(blocked.warnings.some((item) => /operational aircraft of this type are unknown/.test(item))).toBe(true);
    // Aircraft carry no runway requirement; runway length stays an airfield characteristic.
    expect(blocked.warnings.some((item) => /runway/i.test(item))).toBe(false);
    // An administrator-entered speed is a mission assumption, not a template characteristic.
    const assumed = saveMission(s, { ...input, speedKnots: 180 });
    const review = validateMission(assumed.scenario, assumed.mission.id).review;
    expect(review.errors.join(' ')).not.toMatch(/cruise speed/);
    expect(s.military.records.find((item) => item.id === air.aircraft[0].templateId)).toMatchObject({ kind: 'aircraft-type' });
  });

  test('advances every region partially and in one step with identical results', { timeout: 15_000 }, async () => {
    const regions = s.campaign.regions.map((item) => item.id);
    const once = await previewCampaignAdvance(s, { regionIds: regions, durationSeconds: 6 * 3600 }, env);
    const whole = (await commitCampaignAdvance(s, once, env)).scenario;
    const first = await previewCampaignAdvance(s, { regionIds: regions, durationSeconds: 2 * 3600 }, env);
    const middle = (await commitCampaignAdvance(s, first, env)).scenario;
    const second = await previewCampaignAdvance(middle, { regionIds: regions, durationSeconds: 4 * 3600 }, env);
    const split = (await commitCampaignAdvance(middle, second, env)).scenario;
    expect(whole.campaignDate).toBe('1941-12-08T06:00:00.000Z');
    expect(split.campaignDate).toBe(whole.campaignDate);
    expect(split.military.records).toEqual(whole.military.records);
    expect(once.resources.entries).toEqual([]);
    expect(sourceQuantities(whole)).toBe(sourceQuantities(s));
  });

  test('inspects resources without inventing stocks for source units', () => {
    const outlook = resourceOutlook(s.military, fifthDivision, { modeId: 'road' });
    expect(outlook.rows).toEqual([]);
    expect(s.military.records.some((item) => 'inventories' in item && item.inventories.length)).toBe(false);
  });

  test('saves, reopens, branches, exports and imports through the repository', { timeout: 15_000 }, async () => {
    const repository = new LocalRepository('japan-acceptance-' + Date.now());
    const copy = branchScenario(load(), 'Japan acceptance copy', 'Duplicated');
    await repository.save(copy, null);
    const reopened = await repository.get(copy.id);
    expect(reopened?.military.records).toEqual(copy.military.records);
    const exported = JSON.parse(JSON.stringify(reopened));
    const imported = branchScenario(parseScenario(exported), 'Japan acceptance import', 'Imported');
    expect(imported.id).not.toBe(copy.id);
    expect(imported.military.records).toEqual(copy.military.records);
    expect(sourceQuantities(imported)).toBe(sourceQuantities(s));
    expect(readFileSync(path, 'utf8')).toBe(original);
  });
});

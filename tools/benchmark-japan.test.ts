import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { cpus, platform } from 'node:os';
import { expect, test } from 'vitest';
import { parseScenario, type Scenario } from '../packages/domain/model.js';
import { installRecord, validateMilitary } from '../packages/domain/military/operations.js';
import { organizationIndex, descendants } from '../packages/domain/military/organization.js';
import { applyOffset, resolvePoses } from '../packages/domain/military/positions.js';
import { representation } from '../packages/domain/military/representation.js';
import { recordMetadata } from '../packages/domain/military/schema.js';
import { describeTransaction } from '../packages/domain/military/journal.js';
import { editWaypoints, newOrder, saveOrder } from '../packages/domain/movement/orders.js';
import { describeSubject } from '../packages/domain/movement/subjects.js';
import { assessRouteStreamed } from '../packages/domain/terrain/analysis.js';
import { approveAssumption } from '../packages/domain/movement/execution.js';
import { scheduleDeparture } from '../packages/domain/campaign/admin.js';
import { commitCampaignAdvance, previewCampaignAdvance } from '../packages/domain/campaign/advance.js';
import { saveMission, validateMission } from '../packages/domain/aviation/admin.js';
import { branchScenario } from '../packages/domain/movement/history.js';
import { LocalRepository } from '../packages/persistence/repository.js';
import { fixtureProvider } from '../packages/terrain-data/fixture.js';
import { counterPositionKey } from '../apps/web/src/military/hit-cycle.js';

const text = readFileSync(new URL('../scenarios/japan-oob/japan-1941-12-08.scenario.json', import.meta.url), 'utf8');
const round = (ms: number) => Math.round(ms * 100) / 100;
async function measure<T>(task: () => T | Promise<T>, repeat = 1) {
  let result!: T;
  const start = performance.now();
  for (let i = 0; i < repeat; i++) result = await task();
  return { result, ms: round((performance.now() - start) / repeat) };
}

/** Off-road marches of `count` independent ground roots, 30 km east, staggered departures within the first two hours. */
function withActiveFormations(base: Scenario, count: number) {
  // Benchmark-only fictional rate, never a historical value: every ground record uses one demonstration profile.
  const profile = { id: 'benchmark-only', name: 'Benchmark only', status: 'Demonstration', offRoadMetersPerHour: 3000, provisionalMetersPerHour: 3000,
    revision: 'benchmark', updatedAt: base.updatedAt };
  let s = parseScenario({ ...base, mobility: { rules: { ...base.mobility.rules, policy: 'Assumption' }, profiles: [...base.mobility.profiles, profile] },
    military: { ...base.military, records: base.military.records.map((item) => item.kind === 'ground' ? { ...item, mobilityProfileId: profile.id } : item) } });
  const roots = s.military.records.filter((item) => item.kind === 'ground' && item.position.mode === 'independent'
    && describeSubject(s.military.records, item.id)?.independent).slice(0, count);
  const orders = roots.map((root) => {
    const order = newOrder(s, root.id);
    const target = { id: 'bench-' + root.id, coordinates: applyOffset(order.waypoints[0].coordinates, 30_000, 90) };
    return saveOrder(s, { ...editWaypoints(order, [order.waypoints[0], target], 'off-road'), requestedMetersPerHour: 4000 } as typeof order, 'Ready');
  });
  s = { ...s, orders: [...s.orders, ...orders] };
  orders.forEach((order, i) => { s = scheduleDeparture(s, order.id, new Date(Date.parse(s.campaignDate) + (i % 12) * 600_000).toISOString()); });
  return { s, roots: roots.length };
}

test('Japan 1941 full-scenario benchmark', async () => {
  const parse = await measure(() => parseScenario(JSON.parse(text)), 5);
  const s = parse.result;
  const validate = await measure(() => validateMilitary(s.military), 5);
  const poses = await measure(() => resolvePoses(s.military.records), 5);
  const hierarchy = await measure(() => {
    const index = organizationIndex(s.military.records);
    return s.military.records.filter((item) => !item.parentId).map((item) => descendants(item.id, index.children('Administrative')).length);
  }, 5);
  const strategic = await measure(() => representation(s.military.records, { zoom: 4 }), 5);
  const detailed = await measure(() => representation(s.military.records, { zoom: 10, detail: true }), 5);
  const stacks = await measure(() => {
    const groups = new Map<string, number>();
    for (const marker of detailed.result.markers.values()) {
      const key = counterPositionKey(marker.coordinates);
      groups.set(key, (groups.get(key) ?? 0) + 1);
    }
    return Math.max(...groups.values());
  }, 5);
  const target = s.military.records.find((item) => item.name === '5th Division')!;
  const edit = await measure(() => {
    const next = installRecord(s.military, { ...target, ...recordMetadata('edit', target), notes: 'Benchmark edit' });
    return describeTransaction(s.military, next, { scenarioId: s.id, campaignDate: s.campaignDate });
  }, 5);

  const provider = fixtureProvider();
  await provider.ensure(provider.manifest.bounds);
  const env = { sources: [provider] };
  const order = newOrder(s, target.id);
  const routed = editWaypoints(order, [order.waypoints[0], { id: 'bench-target', coordinates: applyOffset(order.waypoints[0].coordinates, 80_000, 45) }], 'off-road');
  const route = await measure(() => assessRouteStreamed({ ...s, orders: [routed] }, routed, env), 3);

  const air = s.military.records.find((item) => item.name === '64th Sentai') as Extract<Scenario['military']['records'][number], { kind: 'air' }>;
  const hostId = (air.position as { hostId: string }).hostId;
  const mission = await measure(() => {
    const host = resolvePoses(s.military.records).get(hostId)!.coordinates;
    const saved = saveMission(s, { name: 'Benchmark patrol', type: 'Patrol', originId: hostId, recoveryId: hostId, departureAt: '1941-12-08T02:00:00.000Z',
      speedKnots: 180, waypoints: [applyOffset(host, 150_000, 45)], allocations: [{ unitId: air.id, templateId: air.aircraft[0].templateId, quantity: 4 }] });
    return validateMission(saved.scenario, saved.mission.id).review;
  }, 3);

  const advance = [];
  for (const count of [0, 10, 50, 100]) {
    const { s: active, roots } = withActiveFormations(s, count);
    const regionIds = active.campaign.regions.map((item) => item.id), none = { sources: [] };
    // Departures start executions; with no terrain data each one waits for an administrator's provisional speed.
    const departing = await measure(() => previewCampaignAdvance(active, { regionIds, durationSeconds: 2 * 3600 }, none));
    let started = (await commitCampaignAdvance(active, departing.result, none)).scenario;
    for (const execution of started.executions) {
      const approved = approveAssumption(started, execution.id, { kind: 'Provisional speed for unknown intervals', metersPerHour: 3000, reason: 'Benchmark only' });
      started = { ...started, executions: approved.executions };
    }
    const preview = await measure(() => previewCampaignAdvance(started, { regionIds, durationSeconds: 6 * 3600 }, none));
    const commit = await measure(() => commitCampaignAdvance(started, preview.result, none));
    const moving = preview.result.subjects.filter((item) => item.travelledMeters > 0).length;
    advance.push({ formations: roots, departures: started.executions.length, moving, departurePreviewMs: departing.ms, previewMs: preview.ms, commitMs: commit.ms });
    expect(moving, preview.result.subjects[0]?.blocked).toBe(roots);
  }

  const repository = new LocalRepository('japan-benchmark-' + Date.now());
  const copy = branchScenario(s, 'Japan benchmark copy', 'Duplicated');
  const firstSave = await measure(() => repository.save(copy, null));
  const edited = { ...copy, military: installRecord(copy.military, { ...target, ...recordMetadata('edit', target), notes: 'Persisted edit' }), updatedAt: new Date(Date.parse(copy.updatedAt) + 1000).toISOString() };
  const editSave = await measure(() => repository.save(edited, copy.updatedAt, copy));
  const reopen = await measure(() => repository.get(copy.id));
  const exported = await measure(() => JSON.stringify(reopen.result));
  const imported = await measure(() => branchScenario(parseScenario(JSON.parse(exported.result)), 'Japan benchmark import', 'Imported'));
  expect(imported.result.military.records).toHaveLength(s.military.records.length);

  const result = {
    records: s.military.records.length, bytes: text.length,
    parseAndValidateScenarioMs: parse.ms, validateMilitaryMs: validate.ms, resolvePosesMs: poses.ms, hierarchyAllRootsMs: hierarchy.ms,
    representation: { strategicZoom4Ms: strategic.ms, strategicMarkers: strategic.result.markers.size,
      detailedZoom10Ms: detailed.ms, detailedMarkers: detailed.result.markers.size, stackGroupingMs: stacks.ms, largestStack: stacks.result },
    recordEditMs: edit.ms, routeAssessmentMs: route.ms, airMissionPlanMs: mission.ms, airMissionErrors: mission.result.errors.length,
    advance, indexedDb: { firstSaveMs: firstSave.ms, editSaveMs: editSave.ms, reopenMs: reopen.ms },
    exportMs: exported.ms, importMs: imported.ms,
    processPeakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024), platform: platform(), node: process.version, cpu: cpus()[0]?.model,
  };
  console.log(JSON.stringify(result, null, 2));
}, 600_000);

import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { applyBulk, previewBulk } from '../../packages/domain/military/bulk.js';
import { parseScenario, type Scenario } from '../../packages/domain/model.js';
import { resolvePoses, type Location } from '../../packages/domain/military/positions.js';
import { describeSubject } from '../../packages/domain/movement/subjects.js';
import { captureTrace, editWaypoints, newOrder, saveOrder, validateOrder } from '../../packages/domain/movement/orders.js';
import { coordinateAt, getComponent, infrastructureIndex } from '../../packages/domain/movement/infrastructure.js';
import { metresBetween } from '../../packages/domain/movement/geometry.js';
import { approveAssumption, assumptionTargets, startExecution } from '../../packages/domain/movement/execution.js';
import { assessRouteStreamed, type AssessmentEnvironment } from '../../packages/domain/terrain/analysis.js';
import { subjectTime } from '../../packages/domain/campaign/clocks.js';
import { commitCampaignAdvance, previewCampaignAdvance } from '../../packages/domain/campaign/advance.js';
import { saveMission, scheduleMission, validateMission } from '../../packages/domain/aviation/admin.js';
import { adjustInventory } from '../../packages/domain/resources/admin.js';
import { resourceState, entityIndex } from '../../packages/domain/resources/catalog.js';
import { naturalEarthManifest } from '../../packages/terrain-data/coarse.js';
import { VectorSurfaceProvider } from '../../packages/terrain-data/vector.js';
import type { InfrastructureReference, MovementOrder } from '../../packages/domain/movement/schema.js';
import { correctiveAction } from '../../packages/domain/diagnostics.js';
import type { MilitaryRecord } from '../../packages/domain/military/schema.js';

/**
 * Complete ground and air operations on the playable Japan 1941 test scenario with the existing engine: configure,
 * prepare movement, assess, resolve diagnostics, start, advance regional clocks, plan and fly an air mission, inspect
 * consumption and replenish. Values are the provisional package's, so only behaviour is asserted, not magnitudes.
 */
const root = new URL('../../', import.meta.url);
const json = (path: string) => JSON.parse(readFileSync(new URL(path, root), 'utf8'));
let s: Scenario;
let env: AssessmentEnvironment;
/** Timings of the operational steps, printed after the suite (see docs/V0_8_1_REPORT.md). */
const timings: Record<string, number> = {};
async function timed<T>(name: string, run: () => T | Promise<T>): Promise<T> {
  const start = performance.now();
  const result = await run();
  timings[name] = Math.round(performance.now() - start);
  return result;
}
afterAll(() => console.log(JSON.stringify({ playableTimingsMs: timings })));
beforeAll(async () => {
  const text = readFileSync(new URL('scenarios/japan-oob/japan-1941-12-08.playable.scenario.json', root), 'utf8');
  s = await timed('parseAndValidateScenario', () => parseScenario(JSON.parse(text)));
  env = { at: s.campaignDate, sources: [new VectorSurfaceProvider(naturalEarthManifest, json('apps/web/public/geography/land.json'), json('apps/web/public/geography/lakes.json'))] };
});

/** A division with an independent position and the road vertex nearest to it. */
function roadNear(s: Scenario) {
  const index = infrastructureIndex(s.features, s.layers);
  const poses = resolvePoses(s.military.records);
  const roads = s.features.filter((feature) => feature.layerId === 'playable-roads');
  let best: { subject: MilitaryRecord; featureId: string; component: number; segment: number; distance: number; length: number } | undefined;
  for (const subject of s.military.records) {
    if (subject.kind !== 'ground' || subject.echelon !== 'Division' || subject.position.mode !== 'independent') continue;
    if (!describeSubject(s.military.records, subject.id)?.independent) continue;
    const at = poses.get(subject.id)!.coordinates;
    for (const road of roads) {
      const lines = road.geometry.type === 'LineString' ? [road.geometry.coordinates] : road.geometry.type === 'MultiLineString' ? road.geometry.coordinates : [];
      lines.forEach((line, component) => {
        if (line.length < 8) return;
        line.forEach((vertex, segment) => {
          if (segment > line.length - 6) return;
          const distance = metresBetween(at, vertex as Location);
          if (!best || distance < best.distance) best = { subject, featureId: road.id, component, segment, distance, length: line.length };
        });
      });
    }
  }
  const ref = (segment: number): InfrastructureReference => {
    const position = { featureId: best!.featureId, component: best!.component, segment, fraction: 0, revision: '' };
    return { ...position, revision: getComponent(index, position)!.revision };
  };
  return { ...best!, ref };
}

describe('playable Japan 1941 operations', () => {
  let order: MovementOrder;
  let subjectId: string;

  test('the scenario contains its OOB, infrastructure, terrain manifests and regional clocks', () => {
    expect(s.military.records.filter((item) => !item.id.startsWith('gameplay:'))).toHaveLength(832);
    const counts = Object.fromEntries(s.layers.map((layer) => [layer.kind, s.features.filter((item) => item.layerId === layer.id).length]));
    expect(counts.Roads).toBeGreaterThan(1000);
    expect(counts.Railways).toBeGreaterThan(500);
    expect(counts.Rivers).toBeGreaterThan(50);
    expect(s.terrain.datasets.map((item) => item.id)).toContain('singapore-johor-pilot');
    expect(s.campaign.regions).toHaveLength(4);
  });

  test('prepares, assesses and starts a ground movement along a road', async () => {
    const near = roadNear(s);
    subjectId = near.subject.id;
    expect(near.distance).toBeLessThan(60_000);
    const draft = newOrder(s, subjectId);
    const index = infrastructureIndex(s.features, s.layers);
    const startRef = near.ref(near.segment), endRef = near.ref(Math.min(near.length - 1, near.segment + 5));
    const point = (ref: InfrastructureReference) => coordinateAt(index, ref) as Location;
    const a = { id: crypto.randomUUID(), coordinates: point(startRef), infrastructure: startRef };
    const b = { id: crypto.randomUUID(), coordinates: point(endRef), infrastructure: endRef };
    let next = editWaypoints(draft, [draft.waypoints[0], a, b], 'off-road');
    next = { ...next, legs: next.legs.map((leg, i) => i === 1 ? { ...leg, mode: 'road' } : leg) };
    next = captureTrace(s, next, next.legs[1].id);
    const errors = validateOrder(s, next).filter((item) => item.severity === 'error');
    expect(errors).toEqual([]);
    order = saveOrder(s, next, 'Ready');
    s = { ...s, orders: [...s.orders, order] };
    const assessment = await timed('routeAssessment', () => assessRouteStreamed(s, order, env));
    expect(assessment.summary.totalMeters).toBeGreaterThan(0);
    // Each diagnostic says what is wrong and what to do about it.
    for (const item of assessment.diagnostics) expect(item.message.length).toBeGreaterThan(20);
    s = { ...s, assessments: [...s.assessments, assessment] };
    // Each diagnostic has a corrective action.
    for (const item of assessment.diagnostics) expect(correctiveAction(item.code), item.code).toBeDefined();
    s = { ...s, assessments: [...s.assessments, assessment] };
    expect(assessment.summary.byMode.road).toBeGreaterThan(20_000);
    const started = startExecution(s, order.id, env);
    s = { ...s, executions: [...s.executions, started.execution] };
    // The off-road approach crosses land cover outside the pilot datasets: approve the profile's provisional speed.
    const unknown = assumptionTargets(assessment, 'Provisional speed for unknown intervals', 0);
    expect(unknown.length).toBeGreaterThan(0);
    const approved = approveAssumption(s, started.execution.id, { kind: 'Provisional speed for unknown intervals', metersPerHour: 2000,
      reason: 'Provisional gameplay value for unknown land cover.' });
    s = { ...s, executions: approved.executions };
    const region = s.campaign.regions.map((item) => item.id);
    const preview = await timed('advancePreview24hWithMarch', () => previewCampaignAdvance(s, { regionIds: region, durationSeconds: 24 * 3600 }, env));
    const subject = preview.subjects.find((item) => item.subjectId === subjectId)!;
    expect(subject.travelledMeters).toBeGreaterThan(5_000);
    expect(preview.resources.entries.some((item) => item.resourceId === 'general-supplies' && item.used > 0)).toBe(true);
    s = (await timed('advanceCommit24hWithMarch', () => commitCampaignAdvance(s, preview, env))).scenario;
    const execution = s.executions.find((item) => item.orderId === order.id)!;
    expect(execution.distanceMeters).toBeGreaterThan(5_000);
  }, 30_000);

  test('plans, validates, schedules and flies an air mission from a configured airfield', async () => {
    const air = s.military.records.find((item): item is Extract<MilitaryRecord, { kind: 'air' }> => item.kind === 'air' && item.position.mode === 'hosted' &&
      item.aircraft.some((row) => (row.operational ?? 0) >= 4 && s.military.records.some((type) => type.id === row.templateId && type.name.startsWith('Ki-27'))))!;
    expect(air).toBeDefined();
    const row = air.aircraft.find((item) => (item.operational ?? 0) >= 4)!;
    const hostId = (air.position as { hostId: string }).hostId;
    const host = resolvePoses(s.military.records).get(hostId)!.coordinates;
    const input = { name: 'Playable patrol', type: 'Patrol' as const, originId: hostId, recoveryId: hostId, departureAt: new Date(Date.parse(subjectTime(s, hostId)) + 2 * 3600_000).toISOString(),
      waypoints: [[host[0] + 0.8, host[1]] as Location], allocations: [{ unitId: air.id, templateId: row.templateId, quantity: 4 }], timeOnStationMinutes: 30 };
    const saved = saveMission(s, input);
    const validated = await timed('missionValidation', () => validateMission(saved.scenario, saved.mission.id));
    expect(validated.review.errors).toEqual([]);
    expect(validated.review.warnings.join(' ')).toMatch(/provisional/);
    const scheduled = scheduleMission(validated.scenario, saved.mission.id);
    const fuelBefore = resourceState(scheduled.military.records.find((item) => item.id === hostId) as never, 'aviation-fuel',
      entityIndex(scheduled.military.records), scheduled.military.settings)!.quantity!;
    const regions = scheduled.campaign.regions.map((item) => item.id);
    const preview = await timed('advancePreview12hWithMission', () => previewCampaignAdvance(scheduled, { regionIds: regions, durationSeconds: 12 * 3600 }, env));
    const advanced = (await commitCampaignAdvance(scheduled, preview, env)).scenario;
    const mission = advanced.aviation.missions.find((item) => item.id === saved.mission.id)!;
    expect(mission.status).toBe('Completed');
    const fuelAfter = resourceState(advanced.military.records.find((item) => item.id === hostId) as never, 'aviation-fuel',
      entityIndex(advanced.military.records), advanced.military.settings)!.quantity!;
    expect(fuelAfter).toBeLessThan(fuelBefore);
    // Stationary ground units consume general supplies; replenishing restores the quantity.
    const division = advanced.military.records.find((item) => item.kind === 'ground' && item.echelon === 'Division')!;
    const index = entityIndex(advanced.military.records);
    const supplies = resourceState(division as never, 'general-supplies', index, advanced.military.settings)!;
    expect(supplies.quantity).toBeLessThan(900);
    const refilled = adjustInventory(advanced.military, division.id, 'general-supplies', { mode: 'fill' });
    expect(resourceState(refilled.records.find((item) => item.id === division.id) as never, 'general-supplies', entityIndex(refilled.records), undefined)?.quantity).toBe(900);
  }, 30_000);

  test('bulk edits every ground unit within interactive time', async () => {
    const request = { selection: { ids: [], filter: { kinds: ['ground'] }, branches: [] },
      change: { inventories: [{ resourceId: 'general-supplies', mode: 'fill' as const }] }, reason: 'Benchmark' };
    const preview = await timed('bulkPreview618Ground', () => previewBulk(s.military, request, s.mobility.profiles.map((item) => item.id)));
    expect(preview.affected).toBeGreaterThan(600);
    const { scenario } = await timed('bulkApply618Ground', () => applyBulk(s, { ...request, basis: preview.basis }));
    await timed('validateAfterBulk', () => parseScenario(JSON.parse(JSON.stringify(scenario))));
    expect(timings.bulkPreview618Ground).toBeLessThan(5000);
  }, 30_000);
});

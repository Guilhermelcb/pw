import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { parseScenario, type Scenario } from '../../packages/domain/model.js';
import { applyGameplayPackage } from '../../packages/domain/military/gameplay.js';
import { detachPhysical } from '../../packages/domain/military/arrangements.js';
import { applyOffset, resolvePoses, type Location } from '../../packages/domain/military/positions.js';
import { militaryRecordSchema, type MilitaryRecord } from '../../packages/domain/military/schema.js';
import { describeSubject } from '../../packages/domain/movement/subjects.js';
import { editWaypoints, newOrder, saveOrder, validateOrder } from '../../packages/domain/movement/orders.js';
import { approveAssumption, assumptionTargets, startExecution } from '../../packages/domain/movement/execution.js';
import { assessRouteStreamed, type AssessmentEnvironment } from '../../packages/domain/terrain/analysis.js';
import { commitCampaignAdvance, previewCampaignAdvance } from '../../packages/domain/campaign/advance.js';
import { governingRegion, subjectTime, syncSubjectClocks } from '../../packages/domain/campaign/clocks.js';
import { createRegion } from '../../packages/domain/campaign/admin.js';
import { newFeature, newLayer } from '../../packages/domain/model.js';
import { saveMission, scheduleMission, validateMission } from '../../packages/domain/aviation/admin.js';
import { naturalEarthManifest } from '../../packages/terrain-data/coarse.js';
import { VectorSurfaceProvider } from '../../packages/terrain-data/vector.js';
import { completenessSummary, scenarioCompleteness } from '../../packages/domain/catalog/completeness.js';
import { researchInventories } from '../../packages/domain/catalog/inventory.js';
import { commitImport, emptyCatalog } from '../../packages/domain/catalog/catalog.js';
import { validateResearch } from '../../packages/domain/catalog/research.js';
import { applyCatalog, planCatalogApplication } from '../../packages/domain/catalog/apply.js';

/**
 * v0.9.1 joint scenario acceptance. Works on a disposable copy of the complete joint December 1941 scenario with the
 * existing provisional gameplay package. Navy and Allied gaps are filled only where an operation needs them, with
 * values labeled "Test fixture" that are not historical. Afterwards a fictional dataset standing in for researched
 * values is imported into the reference catalog and applied without rebuilding the scenario.
 */
const root = new URL('../../', import.meta.url);
const json = (path: string) => JSON.parse(readFileSync(new URL(path, root), 'utf8'));
const original = readFileSync(new URL('scenarios/japan-oob/japan-1941-12-08.scenario.json', root), 'utf8');
const fixture = 'Test fixture: not historical. Used only to exercise software in the joint acceptance test.';
const results: Record<string, unknown> = {};
afterAll(() => console.log(JSON.stringify({ jointAcceptance: results })));

let s: Scenario;
let env: AssessmentEnvironment;
const sourceQuantities = (x: Scenario) => JSON.stringify(x.military.records.filter((item) => !item.id.startsWith('gameplay:') && !item.id.startsWith('test-fixture:'))
  .map((item) => [item.id, item.additional.sourceRows, 'strength' in item ? item.strength : undefined, 'equipment' in item ? item.equipment : undefined,
    'aircraft' in item ? item.aircraft.map((row) => [row.templateId, row.present, row.authorized]) : undefined]));
const byName = (x: Scenario, name: string, kind?: string) => x.military.records.find((item) => item.name === name && (!kind || item.kind === kind))!;
const faction = (x: Scenario, name: string) => x.military.records.find((item) => item.kind === 'faction' && item.name === name)!.id;

/** Test-fixture naval characteristics for the classes and ships an operation needs. */
function navalFixture(x: Scenario, shipIds: string[]): Scenario {
  const ships = x.military.records.filter((item): item is Extract<MilitaryRecord, { kind: 'ship' }> => item.kind === 'ship' && shipIds.includes(item.id));
  const specs = { maximumKnots: 30, cruisingKnots: 14, fuelCapacityTonnes: 600, fuelProfile: [{ knots: 8, tonnesPerHour: 0.6 }, { knots: 30, tonnesPerHour: 6 }] };
  const tag = { package: 'test-fixture', version: '1', specs: ['maximumKnots', 'cruisingKnots', 'fuelCapacityTonnes'], fuelProfile: true };
  const classes = new Set(ships.map((ship) => ship.templateId).filter((id): id is string => !!id));
  const created: MilitaryRecord[] = [];
  const unclassified = ships.filter((ship) => !ship.templateId);
  if (unclassified.length) created.push(militaryRecordSchema.parse({ id: 'test-fixture:ship-class', kind: 'ship-class', name: 'Test fixture class (not historical)',
    createdAt: x.campaignDate, updatedAt: x.campaignDate, revision: 'test-fixture', notes: fixture, specs, additional: { gameplay: tag } }));
  const records = x.military.records.map((item) => {
    if (item.kind === 'ship-class' && classes.has(item.id))
      return militaryRecordSchema.parse({ ...item, specs: { ...item.specs, ...specs }, notes: fixture, additional: { ...item.additional, gameplay: tag } });
    if (item.kind === 'ship' && shipIds.includes(item.id))
      return militaryRecordSchema.parse({ ...item, templateId: item.templateId ?? 'test-fixture:ship-class',
        inventories: [...item.inventories, { resource: 'Ship fuel', resourceId: 'ship-fuel', unit: 't', quantity: 500, source: fixture }] });
    return item;
  });
  return { ...x, military: { ...x.military, records: [...records, ...created] } };
}

/** Plan an order along the first bearing that the assessment finds passable, then start it. */
async function move(x: Scenario, subjectId: string, mode: string, metres: number): Promise<Scenario> {
  const draft = newOrder(x, subjectId);
  for (const bearing of [90, 0, 180, 270, 45, 135, 225, 315]) {
    const target = { id: crypto.randomUUID(), coordinates: applyOffset(draft.waypoints[0].coordinates, metres, bearing) as Location };
    const edited = editWaypoints(draft, [draft.waypoints[0], target], mode);
    if (validateOrder(x, edited).some((item) => item.severity === 'error')) continue;
    const order = saveOrder(x, { ...edited, name: 'Joint acceptance · ' + byIdName(x, subjectId) }, 'Ready');
    let next: Scenario = { ...x, orders: [...x.orders, order] };
    const assessment = await assessRouteStreamed(next, order, env);
    if (assessment.summary.impassableMeters > 0) continue;
    next = { ...next, assessments: [...next.assessments, assessment] };
    const started = startExecution(next, order.id, env);
    next = { ...next, executions: [...next.executions, started.execution] };
    if (assumptionTargets(assessment, 'Provisional speed for unknown intervals', 0).length)
      next = { ...next, executions: approveAssumption(next, started.execution.id, { kind: 'Provisional speed for unknown intervals', metersPerHour: 2000,
        reason: 'Provisional gameplay value for unknown land cover (joint acceptance).' }).executions };
    return next;
  }
  throw Error('No passable bearing for ' + subjectId);
}
const byIdName = (x: Scenario, id: string) => x.military.records.find((item) => item.id === id)?.name ?? id;

beforeAll(async () => {
  env = { at: '1941-12-08T00:00:00.000Z', sources: [new VectorSurfaceProvider(naturalEarthManifest, json('apps/web/public/geography/land.json'), json('apps/web/public/geography/lakes.json'))] };
  s = parseScenario(JSON.parse(original));
});

describe('joint December 1941 scenario acceptance', () => {
  let baseline: string;
  test('a disposable copy takes the provisional package without changing source quantities', () => {
    baseline = sourceQuantities(s);
    results.records = s.military.records.length;
    results.completenessBefore = completenessSummary(scenarioCompleteness(s));
    s = applyGameplayPackage(s, json('scenarios/japan-oob/provisional-gameplay.json'), { actor: 'Joint acceptance', reason: 'Disposable acceptance copy.' });
    // Regional clocks with simple test boundaries (not historical theatre limits), as in the playable build.
    const layer = { ...newLayer('Test clock regions', 'Regions', '#9aa4b2'), id: 'test-fixture-regions' };
    s = { ...s, layers: [...s.layers, layer] };
    const rings: [string, [number, number][]][] = [['North (test)', [[110, 31], [148, 31], [148, 52], [110, 52], [110, 31]]],
      ['Central China and Taiwan (test)', [[100, 20.5], [124, 20.5], [124, 31], [100, 31], [100, 20.5]]],
      ['South (test)', [[95, -12], [160, -12], [160, 20.5], [95, 20.5], [95, -12]]]];
    for (const [index, [name, ring]] of rings.entries()) {
      const feature = { ...newFeature(layer.id, name, { type: 'Polygon', coordinates: [ring] }, {}), id: 'test-fixture-region:' + index };
      s = createRegion({ ...s, features: [...s.features, feature] }, { name, boundaryFeatureId: feature.id });
    }
    expect(sourceQuantities(s)).toBe(baseline);
    results.completenessWithPackage = completenessSummary(scenarioCompleteness(s));
  });

  test('runs simultaneous ground, naval and air operations for several factions and regions', async () => {
    const t0 = performance.now();
    // Ground: a Japanese and a Chinese division, off-road with the provisional speed approved for unknown land cover.
    const japanese = s.military.records.find((item) => item.kind === 'ground' && item.echelon === 'Division' && item.factionId === faction(s, 'Empire of Japan') &&
      item.position.mode === 'independent' && describeSubject(s.military.records, item.id)?.independent)!;
    const chinese = s.military.records.find((item) => item.kind === 'ground' && item.echelon === 'Division' && item.factionId === faction(s, 'Republic of China') &&
      item.position.mode === 'independent' && describeSubject(s.military.records, item.id)?.independent)!;
    s = await move(s, japanese.id, 'off-road', 15_000);
    s = await move(s, chinese.id, 'off-road', 15_000);
    // Naval: a Japanese destroyer division detached from its fleet, and the Commonwealth Singapore Station.
    const destroyers = byName(s, '30. DD Division', 'naval');
    const detached = { ...s, military: detachPhysical(s.military, destroyers.id) };
    s = { ...detached, campaign: syncSubjectClocks(s, detached) };
    const station = byName(s, 'Singapore Station', 'naval');
    const navalShips = s.military.records.filter((item) => item.kind === 'ship' && item.position.mode === 'formation-relative' &&
      [destroyers.id, station.id].includes(item.position.formationId)).map((item) => item.id);
    s = navalFixture(s, navalShips);
    s = await move(s, destroyers.id, 'open-water', 40_000);
    s = await move(s, station.id, 'open-water', 30_000);
    // Air: a Japanese squadron with provisional Ki-27 characteristics flies a patrol from its configured airfield.
    const air = s.military.records.find((item): item is Extract<MilitaryRecord, { kind: 'air' }> => item.kind === 'air' && item.position.mode === 'hosted' &&
      item.aircraft.some((row) => (row.operational ?? 0) >= 4 && s.military.records.some((type) => type.id === row.templateId && type.name.startsWith('Ki-27'))))!;
    const row = air.aircraft.find((item) => (item.operational ?? 0) >= 4)!;
    const hostId = (air.position as { hostId: string }).hostId;
    const host = resolvePoses(s.military.records).get(hostId)!.coordinates;
    const saved = saveMission(s, { name: 'Joint acceptance patrol', type: 'Patrol', originId: hostId, recoveryId: hostId,
      departureAt: new Date(Date.parse(subjectTime(s, hostId)) + 3600_000).toISOString(), waypoints: [[host[0] + 0.6, host[1]]],
      allocations: [{ unitId: air.id, templateId: row.templateId, quantity: 4 }], timeOnStationMinutes: 30 });
    const validated = validateMission(saved.scenario, saved.mission.id);
    expect(validated.review.errors).toEqual([]);
    s = scheduleMission(validated.scenario, saved.mission.id);
    results.preparationMs = Math.round(performance.now() - t0);
    expect(s.executions.filter((item) => item.status === 'Active')).toHaveLength(4);
    const movers = new Set(s.executions.map((item) => item.subjectId));
    const regions = new Set([...movers, hostId].map((id) => JSON.stringify(governingRegion(s, id))));
    expect(regions.size).toBeGreaterThan(1);
    results.operations = { executions: s.executions.length, missions: s.aviation.missions.length, factions: 3, regionsTouched: regions.size };
  }, 120_000);

  test('one 12-hour advance equals three 4-hour advances and keeps source quantities', async () => {
    const regions = s.campaign.regions.map((item) => item.id);
    const t0 = performance.now();
    const once = await previewCampaignAdvance(s, { regionIds: regions, durationSeconds: 12 * 3600 }, env);
    const whole = (await commitCampaignAdvance(s, once, env)).scenario;
    results.advance12hMs = Math.round(performance.now() - t0);
    let split = s;
    for (let i = 0; i < 3; i++) {
      const preview = await previewCampaignAdvance(split, { regionIds: regions, durationSeconds: 4 * 3600 }, env);
      split = (await commitCampaignAdvance(split, preview, env)).scenario;
    }
    expect(whole.campaignDate).toBe(split.campaignDate);
    const state = (x: Scenario) => x.executions.map((item) => [item.id, item.status, Math.round(item.distanceMeters)]);
    expect(state(split)).toEqual(state(whole));
    expect(whole.aviation.missions.map((item) => item.status)).toEqual(split.aviation.missions.map((item) => item.status));
    const fuel = (x: Scenario) => x.military.records.filter((item) => item.kind === 'ship' && item.inventories.length)
      .map((item) => [item.id, Math.round(((item as Extract<MilitaryRecord, { kind: 'ship' }>).inventories[0].quantity ?? 0) * 1000)]);
    expect(fuel(split)).toEqual(fuel(whole));
    expect(whole.executions.every((item) => item.distanceMeters > 0)).toBe(true);
    expect(whole.aviation.missions[0].status).toBe('Completed');
    expect(sourceQuantities(whole)).toBe(baseline);
    results.travelledKm = whole.executions.map((item) => Math.round(item.distanceMeters / 100) / 10);
    s = { ...whole, campaign: { ...whole.campaign } };
  }, 120_000);

  test('imported researched characteristics replace provisional values without rebuilding the scenario', () => {
    // Fictional values stand in for a research dataset; the structure is what is tested.
    const inventory = researchInventories(s);
    const sourceInventory = researchInventories(parseScenario(JSON.parse(original)));
    const ki27 = inventory.aircraft.items.find((item) => item.name.startsWith('Ki-27'))!;
    const kagero = inventory['ship-class'].items.find((item) => item.scope === 'Class' && item.name === 'Kagero')!;
    const station = sourceInventory['ship-class'].items.filter((item) => item.scope === 'Unclassified ship' && ['Mauritius', 'Stronghold'].includes(item.name));
    const research = validateResearch({ format: 'pacific-atlas-research', formatVersion: 1, datasetId: 'joint-acceptance-fictional', title: 'Joint acceptance (fictional values)',
      sources: [{ id: 'F1', citation: 'Fictional test source' }],
      entries: [
        { catalogId: ki27.suggestedCatalogId, entityType: 'aircraft', name: ki27.name, inventoryIds: [ki27.inventoryId], observations: [
          { characteristic: 'cruisingKnots', value: 195, unit: 'kn', valueStatus: 'Reported', sourceIds: ['F1'], confidence: 'High' },
          { characteristic: 'combatRadiusKm', value: null, valueStatus: 'Unknown', confidence: 'Low' }] },
        { catalogId: kagero.suggestedCatalogId, entityType: 'ship-class', name: 'Kagero', inventoryIds: [kagero.inventoryId], observations: [
          { characteristic: 'maximumKnots', value: 35, unit: 'kn', valueStatus: 'Reported', sourceIds: ['F1'], confidence: 'High' }] },
        { catalogId: 'ship-class:test-fixture-allied', entityType: 'ship-class', name: 'Fictional allied class', inventoryIds: station.map((item) => item.inventoryId), observations: [
          { characteristic: 'standardTonnes', value: 5000, unit: 't', valueStatus: 'Reported', sourceIds: ['F1'], confidence: 'Medium' }] },
      ] });
    expect(research.issues.filter((item) => item.level === 'error')).toEqual([]);
    const catalog = commitImport(emptyCatalog(), research, { strategy: 'upgrade' }, { actor: 'Joint acceptance' });
    const plan = planCatalogApplication(s, catalog);
    results.catalogPlan = { targets: plan.targets.length, counts: plan.counts, operations: plan.operations.map((item) => item.type + ': ' + item.name + ' (' + item.status + ')') };
    const before = s;
    const { scenario } = applyCatalog(s, catalog, { reason: 'Joint acceptance: replace provisional values' });
    const type = scenario.military.records.find((item) => item.id === ki27.scenarioRecordIds[0]) as Extract<MilitaryRecord, { kind: 'aircraft-type' }>;
    expect(type.specs.cruisingKnots).toBe(195);
    expect(type.specs.provisional ?? []).not.toContain('cruisingKnots');
    expect(type.specs.combatRadiusKm).toBe((before.military.records.find((item) => item.id === type.id) as typeof type).specs.combatRadiusKm);
    const kageroClass = scenario.military.records.find((item) => item.id === kagero.scenarioRecordIds[0]) as Extract<MilitaryRecord, { kind: 'ship-class' }>;
    expect(kageroClass.specs.maximumKnots).toBe(35);
    // The Commonwealth ships keep their test-fixture class: an identified class never replaces an assigned one silently.
    expect(station).toHaveLength(2);
    expect(plan.targets.find((item) => item.entryId === 'ship-class:test-fixture-allied')).toBeUndefined();
    expect(plan.unlinked.find((item) => item.entryId === 'ship-class:test-fixture-allied')?.reason).toMatch(/already have a ship class/);
    // Campaign state is untouched; the moving destroyer division is flagged for review rather than recalculated.
    expect(sourceQuantities(scenario)).toBe(baseline);
    expect(scenario.executions).toEqual(before.executions);
    const destroyerOrder = scenario.orders.find((item) => item.name.includes('30. DD Division'))!;
    expect(validateOrder(scenario, destroyerOrder).some((item) => item.code === 'stale-subject')).toBe(true);
    expect(plan.operations.some((item) => item.name.includes('30. DD Division'))).toBe(true);
    results.completenessAfterCatalog = completenessSummary(scenarioCompleteness(scenario));
  });
});

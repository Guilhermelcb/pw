import { beforeAll, expect, test } from 'vitest';
import { fixtureProvider } from '../../packages/terrain-data/fixture.js';
import { campaignSandbox } from '../../packages/domain/campaign/sandbox.js';
import { commitCampaignAdvance, previewCampaignAdvance, type AdvanceRequest } from '../../packages/domain/campaign/advance.js';
import { syncSubjectClocks } from '../../packages/domain/campaign/clocks.js';
import { assessRoute } from '../../packages/domain/terrain/analysis.js';
import { attachPhysical, detachPhysical } from '../../packages/domain/military/arrangements.js';
import { resolvePoses } from '../../packages/domain/military/positions.js';
import { isEntity } from '../../packages/domain/military/schema.js';
import type { Scenario } from '../../packages/domain/model.js';

/**
 * v0.9.1 simulation regression. The fictional campaign sandbox runs ground movement (road and railway), a fuel-limited
 * naval passage, air missions including recovery aboard a moving carrier, ground, naval and aviation fuel, stationary
 * supply consumption, three regional clocks with pending transfers and a dated bridge destruction and repair. The same
 * eighteen hours are simulated in one advancement and in several smaller ones; the committed operational state must agree.
 */
const provider = fixtureProvider();
const env = { sources: [provider] };
beforeAll(async () => { await provider.ensure(provider.manifest.bounds); });
const start = Date.parse('1941-12-08T00:00:00.000Z');
const at = (hours: number) => new Date(start + hours * 3_600_000).toISOString();
const regionId = (s: Scenario, prefix: string) => s.campaign.regions.find((item) => item.name.includes(prefix))!.id;
const all = (s: Scenario) => s.campaign.regions.map((item) => item.id);

async function advance(s: Scenario, request: AdvanceRequest) {
  const preview = await previewCampaignAdvance(s, request, env);
  return (await commitCampaignAdvance(s, preview, env)).scenario;
}

/** The sandbox with the Kestrel road bridge destroyed at 03:00 and repaired at 14:00. The road march
 * reaches it at about 12:15, waits at the bridge and resumes after the repair (fictional conditions). */
function sandbox(): Scenario {
  const s = campaignSandbox();
  const order = s.orders.find((item) => item.name.startsWith('Kestrel road'))!;
  const bridge = assessRoute(s, order, env).summary.crossings.find((item) => item.structureId)!;
  const condition = (condition: 'Destroyed' | 'Operational', hours: number) => ({ id: 'bridge-' + condition, featureId: bridge.structureId!, condition,
    effectiveFrom: at(hours), enabled: true, priority: 0, revision: condition, reason: 'Fictional regression condition', actor: 'Test',
    createdAt: at(0), updatedAt: at(0) });
  return { ...s, infrastructureConditions: [...s.infrastructureConditions, condition('Destroyed', 3), condition('Operational', 14)] };
}


/**
 * Structural equality with numbers compared to within 0.01 (metres, seconds, litres, tonnes) or 1e-9 relative. Campaign
 * times are stored to the millisecond, so a split advancement may move a formation up to one millisecond less.
 */
function same(actual: unknown, expected: unknown, path: string) {
  if (typeof expected === 'number' && typeof actual === 'number') {
    expect(Math.abs(actual - expected), path + ': ' + actual + ' vs ' + expected).toBeLessThanOrEqual(Math.max(1e-2, Math.abs(expected) * 1e-9));
    return;
  }
  if (Array.isArray(expected) && Array.isArray(actual)) {
    expect(actual.length, path).toBe(expected.length);
    expected.forEach((item, index) => same(actual[index], item, path + '[' + index + ']'));
    return;
  }
  expect(actual, path).toEqual(expected);
}
function agree(a: ReturnType<typeof operational>, b: ReturnType<typeof operational>, keys = Object.keys(a) as (keyof typeof a)[]) {
  for (const key of keys) same(b[key], a[key], key);
}

/** Operational state that must not depend on how the time was divided. Identifiers and edit times are left out. */
function operational(s: Scenario) {
  const poses = resolvePoses(s.military.records);
  return ({
    regions: s.campaign.regions.map((item) => [item.name, item.at]),
    positions: [...poses].filter(([id]) => s.military.records.some((record) => record.id === id && isEntity(record)))
      .map(([id, pose]) => [id, pose.coordinates, pose.heading === undefined ? null : Math.round(pose.heading)]).sort(),
    inventories: s.military.records.filter(isEntity).flatMap((record) => record.inventories.map((item) => [record.id, item.resourceId ?? item.resource, item.quantity ?? null])).sort(),
    executions: s.executions.map((item) => [s.orders.find((order) => order.id === item.orderId)?.name, item.status, item.distanceMeters, item.elapsedSeconds,
      item.movingSeconds, item.waitingSeconds, item.railState?.phase ?? null]).sort(),
    schedules: s.campaign.schedules.map((item) => [s.orders.find((order) => order.id === item.orderId)?.name, item.status]).sort(),
    subjects: s.campaign.subjects.map((item) => [item.subjectId, item.lastSimulatedAt, item.position]).sort(),
    transfers: s.campaign.transfers.map((item) => [item.subjectId, item.arrivalAt, item.toRegionId]).sort(),
    missions: s.aviation.missions.map((item) => [item.name, item.status, item.flight?.phase ?? null, item.flight?.position ?? null, item.flight?.flownMeters ?? null,
      item.flight?.fuel?.allocations.map((entry) => entry.remainingLitres) ?? null, item.outcome?.kind ?? null]).sort(),
  });
}

test('one eighteen-hour advancement and several uneven advancements commit the same operations', async () => {
  const s = sandbox();
  const once = await advance(s, { regionIds: all(s), targetAt: at(18) });
  let split = s;
  let halted: Scenario | undefined;
  for (const hours of [0.5, 1, 2.75, 3, 4.25, 5, 7.5, 12, 13, 13.999, 14, 18]) {
    split = await advance(split, { regionIds: all(split), targetAt: at(hours) });
    if (hours === 13.999) halted = split;
  }
  agree(operational(once), operational(split));
  // The scenario exercises what it claims to: the march waits at the destroyed bridge and resumes after the repair,
  // the Tern passage stops at Skua's fuel reserve, railway loading counts as waiting time, and an aircraft lands on the
  // moving carrier.
  const march = (state: Scenario) => state.executions.find((item) => state.orders.find((order) => order.id === item.orderId)?.name.startsWith('Kestrel road'))!;
  expect(march(halted!).distanceMeters).toBeCloseTo(45936.1, 0);
  expect(march(once).distanceMeters).toBeGreaterThan(46000);
  const skua = once.military.records.find((item) => item.id === 'skua') as { inventories: { quantity?: number }[] };
  expect(skua.inventories[0].quantity).toBeCloseTo(4, 6);
  expect(once.executions.some((item) => item.waitingSeconds >= 21600)).toBe(true);
  expect(once.aviation.missions.find((item) => item.name.startsWith('Puffin patrol'))).toMatchObject({ status: 'Completed', outcome: { kind: 'Recovered' } });
});

test('advancing regions separately to the same time commits the same operations as advancing them together', async () => {
  const s = sandbox();
  const together = await advance(s, { regionIds: all(s), targetAt: at(18) });
  let separate = s;
  // Out of order and with intermediate stops: the sea first, then the river and west regions, then the default region.
  let transferred = false;
  for (const [name, hours] of [['Tern', 6], ['River', 4], ['West', 9], ['River', 12], ['Tern', 18], ['West', 13], ['River', 18], ['West', 18]] as const) {
    separate = await advance(separate, { regionIds: [regionId(separate, name)], targetAt: at(hours) });
    transferred ||= separate.campaign.transfers.length > 0;
  }
  separate = await advance(separate, { regionIds: all(separate), targetAt: at(18) });
  // A formation crossing from the West sector waited at the boundary for the River sector's clock.
  expect(transferred).toBe(true);
  agree(operational(together), operational(separate));
});

test('detaching and reattaching a unit between advancements does not change the outcome', async () => {
  const s = sandbox();
  const once = await advance(s, { regionIds: all(s), targetAt: at(8) });
  let split = await advance(s, { regionIds: all(s), targetAt: at(4) });
  const unit = split.military.records.find((item) => isEntity(item) && item.position.mode === 'formation-relative'
    && split.executions.some((execution) => execution.participantIds.includes(item.id)))!;
  const formation = (unit as { position: { formationId: string } }).position.formationId;
  const detached = { ...split, military: detachPhysical(split.military, unit.id) };
  detached.campaign = syncSubjectClocks(split, detached);
  const attached = { ...detached, military: attachPhysical(detached.military, unit.id, formation, 'geographic') };
  attached.campaign = syncSubjectClocks(detached, attached);
  split = await advance(attached, { regionIds: all(attached), targetAt: at(8) });
  const a = operational(once), b = operational(split);
  agree(a, b, ['inventories', 'executions', 'missions', 'regions']);
  const position = (state: ReturnType<typeof operational>) => (state.positions as [string, number[]][]).find(([id]) => id === formation)![1];
  same(position(b), position(a), 'formation position');
});

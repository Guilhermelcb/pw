import { commitCampaignAdvance, previewCampaignAdvance } from '../packages/domain/campaign/advance.js';
import { scheduleDeparture } from '../packages/domain/campaign/admin.js';
import { campaignSandbox, withSandboxRegions } from '../packages/domain/campaign/sandbox.js';
import { parseScenario, type Scenario } from '../packages/domain/model.js';
import { refreshOrder } from '../packages/domain/movement/orders.js';
import { terrainSandbox } from '../packages/domain/movement/terrain-sandbox.js';
import { withResourceExamples } from '../packages/domain/resources/sandbox.js';
import type { TerrainSource } from '../packages/terrain-data/provider.js';

const measure = async <T>(task: () => T | Promise<T>) => {
  const start = performance.now(), result = await task();
  return { result, ms: Math.round((performance.now() - start) * 100) / 100 };
};

/**
 * Fictional benchmark scenario: the Campaign clocks sandbox regions plus `copies` independent clones of the Kestrel
 * Division root, each with a copy of the Kestrel road march order scheduled at a staggered departure time.
 */
export function campaignBenchmarkScenario(copies: number, resources = false, aviation = false) {
  let s: Scenario = aviation ? campaignSandbox() : withSandboxRegions(resources ? withResourceExamples(terrainSandbox()) : terrainSandbox());
  const template = s.orders.find((item) => item.name.startsWith('Kestrel road march'))!;
  const root = s.military.records.find((item) => item.id === template.subjectId)!;
  const clones = Array.from({ length: copies }, (_, i) => (({ ...root, id: 'bench-formation-' + i, name: 'Fictional benchmark formation ' + (i + 1), templateId: 'demo-rifle-regiment',
    // v0.6.3: with resources, each clone carries fictional fuel and supplies; the rifle composition supplies its supply rules.
    ...(resources ? { inventories: [{ resource: 'Ground fuel', resourceId: 'ground-fuel', unit: 'L', quantity: 4000 }, { resource: 'General supplies', resourceId: 'general-supplies', unit: 't', quantity: 30 }],
      resourceProfile: { capacities: [], rules: [{ resourceId: 'ground-fuel', activity: 'Moving', perKm: 40, status: 'Demonstration' }] } } : {}) }) as typeof root));
  s = { ...s, military: { ...s.military, records: [...s.military.records, ...clones] } };
  const orders = clones.map((clone, i) => ({ ...template, id: 'bench-order-' + i, revision: 'bench-' + i, subjectId: clone.id,
    name: 'Fictional benchmark march ' + (i + 1), status: 'Ready' as const, snapshot: refreshOrder(s, { ...template, subjectId: clone.id }).snapshot }));
  s = parseScenario(JSON.parse(JSON.stringify({ ...s, orders: [...s.orders, ...orders] })));
  orders.forEach((order, i) => { s = scheduleDeparture(s, order.id, new Date(Date.parse(s.campaignDate) + (i % 12) * 600_000).toISOString()); });
  return s;
}

/** Times preview and commit of simultaneous advancement across every region for several formation counts. */
export async function campaignBenchmark(sources: TerrainSource[], counts = [10, 50, 100], resources = false, aviation = false) {
  const env = { sources }, rows = [];
  for (const copies of counts) {
    const s = campaignBenchmarkScenario(copies, resources, aviation), regionIds = s.campaign.regions.map((item) => item.id);
    const preview = await measure(() => previewCampaignAdvance(s, { regionIds, durationSeconds: 6 * 3600 }, env));
    const commit = await measure(() => commitCampaignAdvance(s, preview.result, env));
    const next = commit.result.scenario;
    const second = await measure(() => previewCampaignAdvance(next, { regionIds, durationSeconds: 6 * 3600 }, env));
    rows.push({ formations: copies, moving: preview.result.subjects.filter((item) => item.travelledMeters > 0).length,
      departures: preview.result.subjects.reduce((sum, item) => sum + item.departures.length, 0),
      consumers: preview.result.resources.entries.filter((item) => item.used > 0).length,
      airMissions: preview.result.airMissions.length,
      aviationFuelLoads: preview.result.airMissions.filter((item) => item.fuelLoad && item.fuelLoad.loaded > 0).length,
      receivedFuel: preview.result.airMissions.reduce((sum, item) => sum + (item.fuelLoad?.loaded ?? 0), 0),
      previewMs: preview.ms, commitMs: commit.ms, continuedPreviewMs: second.ms,
      perFormationMs: Math.round(preview.ms / copies * 100) / 100 });
  }
  return rows;
}

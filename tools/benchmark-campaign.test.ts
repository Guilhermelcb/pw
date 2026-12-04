import { cpus, platform } from 'node:os';
import { expect, test } from 'vitest';
import { fixtureProvider } from '../packages/terrain-data/fixture.js';
import { campaignBenchmark } from './campaign-bench.js';

test('Simultaneous regional advancement of many scheduled formations', async () => {
  const provider = fixtureProvider();
  await provider.ensure(provider.manifest.bounds);
  const rows = await campaignBenchmark([provider]);
  for (const row of rows) expect([row.departures, row.moving]).toEqual([row.formations, row.formations]);
  // v0.6.3: the same advancement with fuel and supply consumption on every formation and the sandbox examples.
  const resources = await campaignBenchmark([provider], [10, 50, 100], true);
  for (const row of resources) expect(row.consumers).toBeGreaterThanOrEqual(row.formations * 2);
  console.log(JSON.stringify({ rows, resources, platform: platform(), node: process.version, cpu: cpus()[0]?.model,
    processPeakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024) }, null, 2));
}, 600000);

import { cpus, platform } from 'node:os';
import { expect, test } from 'vitest';
import { fixtureProvider } from '../packages/terrain-data/fixture.js';
import { campaignBenchmark } from './campaign-bench.js';

test('Simultaneous regional advancement of many scheduled formations', async () => {
  const provider = fixtureProvider();
  await provider.ensure(provider.manifest.bounds);
  const rows = await campaignBenchmark([provider]);
  for (const row of rows) expect([row.departures, row.moving]).toEqual([row.formations, row.formations]);
  console.log(JSON.stringify({ rows, platform: platform(), node: process.version, cpu: cpus()[0]?.model,
    processPeakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024) }, null, 2));
}, 600000);

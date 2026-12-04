import { readFile } from 'node:fs/promises';
import { cpus, platform } from 'node:os';
import { expect, test } from 'vitest';
import { movementV061Benchmark } from './movement-v061-bench.js';

test('Crossing, coastline and execution reservation workloads', async () => {
  const result = await movementV061Benchmark(async (path) => JSON.parse(await readFile(new URL('../apps/web/public' + path, import.meta.url), 'utf8')));
  expect(result.network.entries).toBe(result.network.roads);
  expect(result.dependencies.changed).toEqual(['crossings']);
  expect(result.dependencies.feasibility).toBe('Blocked');
  console.log(JSON.stringify({ ...result, platform: platform(), node: process.version, cpu: cpus()[0]?.model,
    processPeakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024) }, null, 2));
}, 60000);

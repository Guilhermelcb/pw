/**
 * v0.5.0 terrain and execution benchmark. Run with:
 *   pnpm exec vitest run tools/benchmark-terrain.test.ts
 * Prints one JSON document. It is not part of the unit suite (`pnpm test` only runs tests/unit). Timings are wall-clock
 * medians from performance.now() in Node with fake-indexeddb; they describe this machine, not a guarantee.
 */
import 'fake-indexeddb/auto';
import { readFile, writeFile } from 'node:fs/promises';
import { cpus, totalmem, platform, release } from 'node:os';
import { test } from 'vitest';
import { measure, type BenchIO } from './terrain-bench.js';

const root = new URL('../apps/web/public', import.meta.url);
const io: BenchIO = {
  readJson: async (path) => JSON.parse(await readFile(new URL('.' + path, root + '/'), 'utf8')),
  readTile: async (url) => {
    try { const data = await readFile(new URL('.' + url, root + '/')); return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength); }
    catch { return undefined; }
  },
};

test('terrain and execution benchmark', async () => {
  const result = {
    measuredAt: new Date().toISOString(),
    environment: 'Node with fake-indexeddb',
    hardware: { cpu: cpus()[0]?.model, cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30), platform: platform() + ' ' + release(), node: process.version },
    method: 'Median wall-clock of repeated runs in Node (Vitest), performance.now(). Pilot tiles read from apps/web/public via the filesystem (OS file cache may be warm); browser network and rendering are not included.',
    ...await measure(io),
  };
  const text = JSON.stringify(result, null, 2);
  console.log(text);
  if (process.env.BENCH_OUT) await writeFile(process.env.BENCH_OUT, text);
}, 600000);

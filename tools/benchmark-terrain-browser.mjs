// Runs tools/terrain-bench.ts inside headless Chromium against the Vite dev server: real IndexedDB, tiles fetched over
// HTTP from the dev server (cold = first fetch in a fresh browser context). Usage: node tools/benchmark-terrain-browser.mjs [out.json]
import { writeFile } from 'node:fs/promises';
import { cpus, totalmem, platform, release } from 'node:os';
import { createServer } from 'vite';
import { chromium } from '@playwright/test';

const server = await createServer({ root: 'apps/web', server: { port: 5199, strictPort: true, host: '127.0.0.1' }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch();
try {
  const page = await (await browser.newContext()).newPage();
  await page.goto('http://127.0.0.1:5199/');
  const measured = await page.evaluate(async (module) => {
    const { measure } = await import(module);
    return measure({
      readJson: async (path) => (await fetch(path)).json(),
      readTile: async (url) => { const response = await fetch(url, { cache: 'no-store' }); return response.ok ? response.arrayBuffer() : undefined; },
    });
  }, '/@fs' + process.cwd() + '/tools/terrain-bench.ts');
  const result = {
    measuredAt: new Date().toISOString(),
    environment: 'Headless Chromium ' + browser.version() + ' (Playwright), Vite dev server, real IndexedDB',
    hardware: { cpu: cpus()[0]?.model, cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30), platform: platform() + ' ' + release() },
    method: 'Median wall-clock of repeated runs in the page, performance.now(). Tiles fetched over loopback HTTP with cache: no-store. Modules served untransformed-for-production by the dev server.',
    ...measured,
  };
  const text = JSON.stringify(result, null, 2);
  console.log(text);
  if (process.argv[2]) await writeFile(process.argv[2], text);
} finally {
  await browser.close();
  await server.close();
}

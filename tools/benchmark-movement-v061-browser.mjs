import { cpus, platform } from 'node:os';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const launch = await createServer({ root: 'apps/web', server: { port: 5199, strictPort: true, host: '127.0.0.1' }, logLevel: 'error' });
await launch.listen();
try {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    // Use a public same-origin document so map rendering and initial application hydration stay outside measured sections.
    await page.goto('http://127.0.0.1:5199/terrain/singapore-johor-gshhg/manifest.json');
    const result = await page.evaluate(async (workspace) => {
      const { movementV061Benchmark } = await import(workspace + '/tools/movement-v061-bench.ts');
      const { LocalRepository } = await import(workspace + '/packages/persistence/repository.ts');
      const repo = new LocalRepository('movement-v061-benchmark');
      try {
        return await movementV061Benchmark(async (path) => (await fetch(path)).json(), async (s) => {
          await repo.save(s, null);
          const reloaded = await repo.get(s.id);
          if (reloaded?.features.length !== s.features.length) throw Error('IndexedDB feature count changed.');
        });
      } finally { await repo.delete(); }
    }, '/@fs' + process.cwd());
    console.log(JSON.stringify({ ...result, chromium: browser.version(), platform: platform(), cpu: cpus()[0]?.model }, null, 2));
  } finally { await browser.close(); }
} finally { await launch.close(); }

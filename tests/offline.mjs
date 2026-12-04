import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script, createContext } from 'node:vm';
import { test } from 'node:test';
import { cases } from './domain-cases.mjs';
const html = readFileSync(new URL('../dist/Pacific-Atlas.html', import.meta.url), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
for (const [i, script] of scripts.entries())
  new Script(script, { filename: 'embedded-' + i + '.js' });
const c = createContext({ crypto: globalThis.crypto, console, structuredClone, TextEncoder, TextDecoder });
c.window = c;
new Script(scripts[4]).runInContext(c);
new Script(scripts.find((source) => source.startsWith('window.atlasLand='))).runInContext(c);
const loader = scripts.at(-1).replace("load('apps/web/src/main');", 'globalThis.getModule=load;');
new Script(loader).runInContext(c);
const mod = (k) => c.getModule('packages/domain/' + k);
for (const [name, run] of Object.entries(
  cases({ model: mod('model'), gis: mod('gis'), history: mod('history'), sample: mod('sandbox') })
))
  test(name, run);


test('Standalone bundle includes the verified detailed shoreline and its license notice', async () => {
  const root = '/terrain/singapore-johor-gshhg/';
  const manifest = JSON.parse(c.atlasTerrainAssets[root + 'manifest.json']);
  const { RegionalVectorProvider } = c.getModule('packages/terrain-data/vector');
  const provider = new RegionalVectorProvider(manifest, async (url) => new TextEncoder().encode(c.atlasTerrainAssets[url]).buffer);
  const result = await provider.ensure(manifest.bounds);
  assert.equal(result.loaded, 1);
  assert.equal(provider.sample([103.76, 1.452]).values.surface, 'sea');
  assert.equal(provider.sample([103.76, 1.44]).values.surface, 'land');
  assert.match(html, /COPYING.LESSERv3/);
});

test('Standalone bundle previews the fictional campaign and persists aviation fuel in the proposed state', async () => {
  const { campaignSandbox } = mod('campaign/sandbox');
  const { previewCampaignAdvance } = mod('campaign/advance');
  const s = campaignSandbox();
  const preview = await previewCampaignAdvance(s, { regionIds: s.campaign.regions.map((item) => item.id), targetAt: '1941-12-08T05:00:00.000Z' }, { sources: [] });
  const ferry = preview.next.aviation.missions.find((item) => item.name.startsWith('Harrier ferry'));
  assert.equal(ferry.status, 'Completed');
  assert.equal(ferry.flight.fuel.allocations[0].loadedLitres, 7200);
  assert.equal(s.aviation.missions.find((item) => item.id === ferry.id).status, 'Scheduled');
});

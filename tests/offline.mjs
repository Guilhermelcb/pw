import { readFileSync } from 'node:fs';
import { Script, createContext } from 'node:vm';
import { test } from 'node:test';
import { cases } from './domain-cases.mjs';
const html = readFileSync(new URL('../dist/Pacific-Atlas.html', import.meta.url), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
for (const [i, script] of scripts.entries())
  new Script(script, { filename: 'embedded-' + i + '.js' });
const c = createContext({ crypto: globalThis.crypto, console, structuredClone });
c.window = c;
new Script(scripts[4]).runInContext(c);
const loader = scripts.at(-1).replace("load('apps/web/src/main');", 'globalThis.getModule=load;');
new Script(loader).runInContext(c);
const mod = (k) => c.getModule('packages/domain/' + k);
for (const [name, run] of Object.entries(
  cases({ model: mod('model'), gis: mod('gis'), history: mod('history'), sample: mod('sandbox') })
))
  test(name, run);

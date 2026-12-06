/**
 * Generate the research pack from the joint scenario: inventories (JSON and CSV), the specification, per-type briefs,
 * JSON schemas and fictional examples. Regenerate with: pnpm research:pack
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { expect, test } from 'vitest';
import { catalogEntityTypes, characteristics, dictionaryRevision } from '../../packages/domain/catalog/dictionary.js';
import { exampleDataset, exampleObservationsCsv, exampleSourcesCsv } from '../../packages/domain/catalog/examples.js';
import { researchInventories, type Inventory } from '../../packages/domain/catalog/inventory.js';
import { readResearchFile, researchJsonSchema, validateResearch } from '../../packages/domain/catalog/research.js';
import { researchBrief, researchSpecification } from '../../packages/domain/catalog/specification.js';
import { parseScenario } from '../../packages/domain/model.js';

const root = new URL('../../', import.meta.url);
const out = new URL('docs/research/', root);
const csvCell = (value: unknown) => { const text = value === undefined || value === null ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  return /[",\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text; };
function inventoryCsv(inventory: Inventory) {
  const header = ['inventoryId', 'suggestedCatalogId', 'scope', 'name', 'aliases', 'factions', 'usageRecords', 'usageQuantity', 'quantityUnit', 'examples', 'scenarioRecordIds', 'populated', 'provisional', 'context'];
  const rows = inventory.items.map((item) => [item.inventoryId, item.suggestedCatalogId, item.scope, item.name, item.aliases.join(';'), item.factions.join(';'),
    item.usage.records, item.usage.quantity, item.usage.quantityUnit, item.usage.examples.join(';'), item.scenarioRecordIds.join(';'),
    Object.keys(item.populated).length ? item.populated : '', item.provisional.join(';'), item.context].map(csvCell).join(','));
  return [header.join(','), ...rows].join('\n') + '\n';
}
const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';

test('generate the research pack from the joint scenario', async () => {
  const scenario = parseScenario(JSON.parse(await readFile(new URL('scenarios/japan-oob/japan-1941-12-08.scenario.json', root), 'utf8')));
  const inventories = researchInventories(scenario);
  for (const dir of ['inventories', 'briefs', 'schemas', 'examples']) await mkdir(new URL(dir + '/', out), { recursive: true });
  for (const type of catalogEntityTypes) {
    await writeFile(new URL('inventories/' + type + '.json', out), json(inventories[type]));
    await writeFile(new URL('inventories/' + type + '.csv', out), inventoryCsv(inventories[type]));
    await writeFile(new URL('briefs/' + type + '.md', out), researchBrief(type, inventories[type]));
  }
  await writeFile(new URL('RESEARCH_SPECIFICATION.md', out), researchSpecification(inventories));
  await writeFile(new URL('schemas/research-dataset.v1.schema.json', out), json(researchJsonSchema()));
  await writeFile(new URL('schemas/characteristics.json', out), json({ format: 'pacific-atlas-characteristics', formatVersion: 1, dictionaryRevision, characteristics }));
  await writeFile(new URL('examples/dataset.example.json', out), json(exampleDataset));
  await writeFile(new URL('examples/observations.example.csv', out), exampleObservationsCsv);
  await writeFile(new URL('examples/sources.example.csv', out), exampleSourcesCsv);
  expect(validateResearch(exampleDataset).issues.filter((item) => item.level === 'error')).toEqual([]);
  expect(readResearchFile('observations.example.csv', exampleObservationsCsv, exampleSourcesCsv).issues.filter((item) => item.level === 'error')).toEqual([]);
  const templates = scenario.military.records.filter((item) => item.kind === 'aircraft-type').length;
  expect(inventories.aircraft.items.reduce((n, item) => n + item.scenarioRecordIds.length, 0)).toBe(templates);
}, 60000);

import { describe, expect, test } from 'vitest';
import { applyCatalog, linkOf, planCatalogApplication } from '../../packages/domain/catalog/apply.js';
import { commitImport, emptyCatalog, planImport, revertImport, type Catalog } from '../../packages/domain/catalog/catalog.js';
import { researchInventories } from '../../packages/domain/catalog/inventory.js';
import { validateResearch } from '../../packages/domain/catalog/research.js';
import { campaignSandbox } from '../../packages/domain/campaign/sandbox.js';
import { validateOrder } from '../../packages/domain/movement/orders.js';
import type { MilitaryRecord } from '../../packages/domain/military/schema.js';

// Every value in this file is fictional test data.
const source = [{ id: 'S1', citation: 'Fictional source A' }, { id: 'S2', citation: 'Fictional source B' }];
const obs = (characteristic: string, value: unknown, unit?: string, extra: Record<string, unknown> = {}) =>
  ({ characteristic, value, unit, valueStatus: 'Reported', sourceIds: ['S1'], confidence: 'High', ...extra });
const dataset = (datasetId: string, entries: unknown[]) => validateResearch({ format: 'pacific-atlas-research', formatVersion: 1, datasetId, title: datasetId, sources: source, entries });
const meta = { actor: 'Test administrator', at: '2026-12-05T00:00:00.000Z' };
const scout = (observations: unknown[], extra: Record<string, unknown> = {}) =>
  ({ catalogId: 'aircraft:demo-scout', entityType: 'aircraft', name: 'Demonstration scout', observations, ...extra });

describe('reference catalog import', () => {
  test('creates entries, keeps unknown distinct from zero and records history', () => {
    const data = dataset('first', [scout([obs('payloadKg', 0, 'kg'), { characteristic: 'combatRadiusKm', value: null, valueStatus: 'Unknown', confidence: 'Low' },
      obs('enduranceHours', 300, 'min', { valueStatus: 'Estimate', note: 'Fictional estimate' })])]);
    const plan = planImport(emptyCatalog(), data, { strategy: 'upgrade' });
    expect(plan.counts).toMatchObject({ new: 1, add: 3, conflict: 0 });
    const catalog = commitImport(emptyCatalog(), data, { strategy: 'upgrade' }, meta);
    const entry = catalog.entries[0];
    expect(catalog.version).toBe(1);
    expect(entry.values.payloadKg).toMatchObject({ value: 0, status: 'Reported' });
    expect(entry.values.combatRadiusKm).toMatchObject({ value: null, status: 'Unknown' });
    expect(entry.values.enduranceHours).toMatchObject({ value: 5, status: 'Estimate' });
    expect(entry.observations).toHaveLength(3);
    expect(catalog.history[0]).toMatchObject({ version: 1, datasetId: 'first', createdEntries: ['aircraft:demo-scout'] });
  });

  test('upgrades unknowns and estimates, reports conflicts and needs approval to overwrite researched values', () => {
    let catalog = commitImport(emptyCatalog(), dataset('first', [scout([obs('maximumKnots', 200, 'kn'), obs('enduranceHours', 5, 'h', { valueStatus: 'Estimate', note: 'x' }),
      { characteristic: 'combatRadiusKm', value: null, valueStatus: 'Unknown', confidence: 'Low' }])]), { strategy: 'upgrade' }, meta);
    const second = dataset('second', [scout([obs('maximumKnots', 210, 'kn'), obs('enduranceHours', 6, 'h'), obs('combatRadiusKm', 400, 'km'),
      obs('cruisingKnots', 150, 'kn'), obs('cruisingKnots', 155, 'kn', { sourceIds: ['S2'], confidence: 'Medium' })])]);
    const plan = planImport(catalog, second, { strategy: 'upgrade' });
    const action = (key: string) => plan.entries[0].values.find((item) => item.key === key)!;
    expect(action('maximumKnots').action).toBe('Conflict');
    expect(action('enduranceHours').action).toBe('Replace');
    expect(action('combatRadiusKm').action).toBe('Replace');
    expect(action('cruisingKnots')).toMatchObject({ action: 'Add', disagreement: true, after: { value: 150 } });
    expect(planImport(catalog, second, { strategy: 'overwrite' }).entries[0].values.find((item) => item.key === 'maximumKnots')!.action).toBe('Conflict');
    expect(planImport(catalog, second, { strategy: 'overwrite', approveOverwrite: true }).entries[0].values.find((item) => item.key === 'maximumKnots')!.action).toBe('Replace');
    catalog = commitImport(catalog, second, { strategy: 'upgrade' }, meta);
    const entry = catalog.entries[0];
    expect(entry.values.maximumKnots.value).toBe(200);
    expect(entry.values.enduranceHours).toMatchObject({ value: 6, status: 'Reported' });
    // Both disagreeing observations and the conflicting one are preserved as evidence.
    expect(entry.observations.filter((item) => item.characteristic === 'cruisingKnots')).toHaveLength(2);
    expect(entry.observations.filter((item) => item.characteristic === 'maximumKnots').map((item) => item.canonical)).toEqual([200, 210]);
    expect(planImport(catalog, dataset('third', [scout([obs('maximumKnots', 220, 'kn')])]), { strategy: 'upgrade', values: { 'aircraft:demo-scout|maximumKnots': 'keep' } })
      .entries[0].values[0].action).toBe('Keep');
  });

  test('never merges similar names automatically; ambiguous entries must be resolved', () => {
    const catalog = commitImport(emptyCatalog(), dataset('first', [scout([obs('maximumKnots', 200, 'kn')], { aliases: ['Scout Mk I'] })]), { strategy: 'upgrade' }, meta);
    const similar = dataset('second', [{ catalogId: 'aircraft:demo-scout-mk-i', entityType: 'aircraft', name: 'Scout Mk I', observations: [obs('maximumKnots', 205, 'kn')] }]);
    const plan = planImport(catalog, similar, { strategy: 'upgrade' });
    expect(plan.entries[0]).toMatchObject({ state: 'Ambiguous', candidates: [{ id: 'aircraft:demo-scout' }] });
    expect(plan.committable).toBe(false);
    expect(() => commitImport(catalog, similar, { strategy: 'upgrade' }, meta)).toThrow(/ambiguous/);
    const separate = commitImport(catalog, similar, { strategy: 'upgrade', matches: { 'aircraft:demo-scout-mk-i': 'new' } }, meta);
    expect(separate.entries.map((item) => item.id)).toEqual(['aircraft:demo-scout', 'aircraft:demo-scout-mk-i']);
    const merged = commitImport(catalog, similar, { strategy: 'upgrade', matches: { 'aircraft:demo-scout-mk-i': 'aircraft:demo-scout' } }, meta);
    expect(merged.entries).toHaveLength(1);
    expect(merged.entries[0].values.maximumKnots.value).toBe(200);
  });

  test('reverts an import while later imports have not changed the same values', () => {
    const first = commitImport(emptyCatalog(), dataset('first', [scout([obs('maximumKnots', 200, 'kn')])]), { strategy: 'upgrade' }, meta);
    const second = commitImport(first, dataset('second', [scout([obs('payloadKg', 100, 'kg')]),
      { catalogId: 'aircraft:demo-other', entityType: 'aircraft', name: 'Other', observations: [obs('maximumKnots', 150, 'kn')] }]), { strategy: 'upgrade' }, meta);
    const { catalog, blocked, removed } = revertImport(second, 2, meta);
    expect(blocked).toEqual([]);
    expect(removed).toEqual(['aircraft:demo-other']);
    expect(catalog.version).toBe(3);
    expect(catalog.entries[0].values.payloadKg).toBeUndefined();
    expect(catalog.entries[0].values.maximumKnots.value).toBe(200);
    expect(catalog.history.find((item) => item.version === 2)!.revertedAt).toBeDefined();
    expect(() => revertImport(catalog, 2, meta)).toThrow(/already/);
  });
});

describe('applying the catalog to a scenario', () => {
  const build = (entries: unknown[]): Catalog => commitImport(emptyCatalog(), dataset('apply', entries), { strategy: 'upgrade' }, meta);
  const find = (records: MilitaryRecord[], id: string) => records.find((item) => item.id === id)!;

  test('replaces provisional values, keeps scenario values and campaign state, and flags dependent operations', () => {
    const s = campaignSandbox();
    const catalog = build([scout([obs('enduranceHours', 6, 'h'), obs('cruisingKnots', 150, 'kn'), obs('payloadKg', 250, 'kg'),
      { characteristic: 'ferryKm', value: null, valueStatus: 'Unknown', confidence: 'Low' },
      obs('fuelConsumptionLitresPerHour', 100, 'L/h', { conditions: { speedKnots: 100 } }), obs('fuelConsumptionLitresPerHour', 160, 'L/h', { conditions: { speedKnots: 160 } })])]);
    const plan = planCatalogApplication(s, catalog, { links: { 'demo-scout': 'aircraft:demo-scout' } });
    const changes = Object.fromEntries(plan.targets[0].changes.map((item) => [item.key, item.action]));
    expect(changes).toEqual({ enduranceHours: 'Replace provisional', cruisingKnots: 'Keep scenario value', payloadKg: 'Set', ferryKm: 'Not applicable',
      fuelConsumptionLitresPerHour: 'Keep scenario value' });
    expect(plan.operations.filter((item) => item.type === 'Air mission').length).toBeGreaterThan(0);
    const { scenario } = applyCatalog(s, catalog, { links: { 'demo-scout': 'aircraft:demo-scout' }, reason: 'Fictional test' });
    const type = find(scenario.military.records, 'demo-scout') as Extract<MilitaryRecord, { kind: 'aircraft-type' }>;
    expect(type.specs).toMatchObject({ enduranceHours: 6, cruisingKnots: 140, payloadKg: 250, ferryKm: 1500 });
    expect(type.specs.provisional ?? []).not.toContain('enduranceHours');
    expect(linkOf(type)).toMatchObject({ entryId: 'aircraft:demo-scout', version: 1, overrides: ['cruisingKnots', 'fuelProfile'] });
    // Quantities and positions are untouched.
    for (const id of ['puffin-flight', 'albatross']) {
      const before = find(s.military.records, id) as Record<string, unknown>, after = find(scenario.military.records, id) as Record<string, unknown>;
      expect(after.position).toEqual(before.position);
      expect(after.inventories).toEqual(before.inventories);
      expect((after as { aircraft?: unknown }).aircraft).toEqual((before as { aircraft?: unknown }).aircraft);
    }
    const flagged = scenario.aviation.missions.filter((item) => item.diagnostics.some((d) => d.includes('Reference catalog')));
    expect(flagged.map((item) => item.id).sort()).toEqual(plan.operations.filter((item) => item.type === 'Air mission').map((item) => item.id).sort());
    expect(scenario.journal.at(-1)).toMatchObject({ type: 'Template modification', reason: 'Fictional test' });
  });

  test('preserves scenario overrides when a newer catalog version is applied', () => {
    const s = campaignSandbox();
    const links = { 'demo-scout': 'aircraft:demo-scout' };
    let catalog = build([scout([obs('payloadKg', 250, 'kg'), obs('serviceCeilingMeters', 6000, 'm')])]);
    let scenario = applyCatalog(s, catalog, { links }).scenario;
    scenario = { ...scenario, military: { ...scenario.military, records: scenario.military.records.map((item) => item.id === 'demo-scout' && item.kind === 'aircraft-type'
      ? { ...item, specs: { ...item.specs, payloadKg: 275 } } : item) } };
    catalog = commitImport(catalog, dataset('newer', [scout([obs('payloadKg', 260, 'kg')])]), { strategy: 'upgrade', values: { 'aircraft:demo-scout|payloadKg': 'replace' }, approveOverwrite: true }, meta);
    const plan = planCatalogApplication(scenario, catalog, {});
    expect(plan.targets[0].changes.find((item) => item.key === 'payloadKg')!.action).toBe('Keep override');
    const kept = applyCatalog(scenario, catalog).scenario;
    expect((find(kept.military.records, 'demo-scout') as Extract<MilitaryRecord, { kind: 'aircraft-type' }>).specs.payloadKg).toBe(275);
    const replaced = applyCatalog(scenario, catalog, { replaceScenarioValues: true }).scenario;
    expect((find(replaced.military.records, 'demo-scout') as Extract<MilitaryRecord, { kind: 'aircraft-type' }>).specs.payloadKg).toBe(260);
  });

  test('a changed ship class makes dependent movement orders stale instead of recalculating them', () => {
    const s = campaignSandbox();
    const order = s.orders.find((item) => item.name.startsWith('Tern Task Force'))!;
    expect(validateOrder(s, order).some((d) => d.code === 'stale-subject')).toBe(false);
    const catalog = build([{ catalogId: 'ship-class:demo-escort', entityType: 'ship-class', name: 'Demo escort', observations: [obs('standardTonnes', 1200, 't')] }]);
    const { scenario, plan } = applyCatalog(s, catalog, { links: { 'demo-escort-class': 'ship-class:demo-escort' } });
    expect(plan.operations.some((item) => item.name === order.name)).toBe(true);
    expect(validateOrder(scenario, scenario.orders.find((item) => item.id === order.id)!).some((item) => item.code === 'stale-subject')).toBe(true);
  });

  test('identifies unclassified ships through inventory references and creates the class template', () => {
    const base = campaignSandbox();
    const s = { ...base, military: { ...base.military, records: base.military.records.map((item) => item.id === 'gannet' && item.kind === 'ship' ? { ...item, templateId: undefined } : item) } };
    const item = researchInventories(s)['ship-class'].items.find((entry) => entry.scenarioRecordIds.includes('gannet'))!;
    expect(item.scope).toBe('Unclassified ship');
    const catalog = build([{ catalogId: 'ship-class:demo-new-class', entityType: 'ship-class', name: 'Demo new class', inventoryIds: [item.inventoryId],
      observations: [obs('maximumKnots', 30, 'kn')] }]);
    const { scenario } = applyCatalog(s, catalog);
    const gannet = find(scenario.military.records, 'gannet') as Extract<MilitaryRecord, { kind: 'ship' }>;
    expect(gannet.templateId).toBe('catalog:ship-class:demo-new-class');
    expect(find(scenario.military.records, 'catalog:ship-class:demo-new-class')).toMatchObject({ kind: 'ship-class', specs: { maximumKnots: 30 } });
  });
});

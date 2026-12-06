import type { Scenario } from '../model.js';
import { describeTransaction } from '../military/journal.js';
import { validateMilitary } from '../military/operations.js';
import { militaryRecordSchema, isEntity, type MilitaryRecord } from '../military/schema.js';
import type { Catalog, CatalogEntry, CatalogValue } from './catalog.js';
import { characteristicByKey, characteristicsFor, targetOf, type Characteristic } from './dictionary.js';
import { researchInventories, shipInventoryIds } from './inventory.js';

/**
 * Applying catalog characteristics to a scenario. Values are copied into the existing templates (aircraft types,
 * ship classes, equipment types, ground templates, capability templates and installation sites), so a scenario stays
 * portable and reproducible and later catalog versions never change it silently.
 *
 * Each template remembers what it received in `additional.catalog`. On a later application a template value that
 * differs from what the catalog last set is a scenario-specific override and is preserved. Values marked provisional
 * (gameplay package values) are replaced and lose their provisional marker. Unknown catalog values never clear a
 * value. Quantities, readiness, damage, inventories, organization and positions are never touched.
 */
export type CatalogLink = { catalogId: string; entryId: string; version: number; appliedAt: string;
  values: Record<string, unknown>; statuses: Record<string, CatalogValue['status']>; overrides?: string[] };
export const linkOf = (record: MilitaryRecord) => record.additional.catalog as CatalogLink | undefined;

export type ApplyAction = 'Set' | 'Replace provisional' | 'Update' | 'Unchanged' | 'Keep override' | 'Keep scenario value' | 'Not applicable';
export type ApplyChange = { key: string; path: string; before: unknown; after: unknown; action: ApplyAction; status: CatalogValue['status']; note?: string };
export type ApplyTarget = { recordId: string; name: string; kind: MilitaryRecord['kind']; entryId: string; created?: boolean;
  changes: ApplyChange[]; assignShips?: string[]; affectedUnits: string[] };
export type AffectedOperation = { type: 'Movement order' | 'Movement execution' | 'Air mission'; id: string; name: string; status: string; reason: string };
export type ApplyPlan = { catalogId: string; version: number; targets: ApplyTarget[]; unlinked: { entryId: string; name: string; reason: string }[];
  affectedUnits: number; operations: AffectedOperation[]; counts: Record<ApplyAction, number> };
export type ApplyOptions = {
  /** Catalog entries to apply; all entries when omitted. */
  entryIds?: string[];
  /** Limit to these scenario records (selected templates). */
  recordIds?: string[];
  /** Replace scenario overrides and unlinked scenario values too. Off by default. */
  replaceScenarioValues?: boolean;
  /** Explicit links chosen by the administrator: scenario record ID → catalog entry ID. */
  links?: Record<string, string>;
};

const templateKinds = new Set(['aircraft-type', 'ship-class', 'equipment-type', 'ground-template', 'capability-template']);
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Where a characteristic lives on a given record, or undefined when the record cannot hold it. */
function pathFor(record: MilitaryRecord, item: Characteristic): string | undefined {
  const path = item.curve?.target ?? item.target;
  if (!path) return undefined;
  if (record.kind === 'installation') return path.startsWith('capability.') ? path : path === 'specs.aircraftCapacity' ? 'capability.aircraftCapacity' : undefined;
  if (record.kind === 'capability-template') return path.startsWith('capability.') ? path : path === 'specs.aircraftCapacity' ? 'capability.aircraftCapacity' : undefined;
  if (record.kind === 'equipment-type') return path === 'specs.category' ? 'category' : path.startsWith('specs.') ? undefined : path;
  if (record.kind === 'ground-template') return path.startsWith('specs.') || path === 'equipment' ? undefined : path;
  return path.startsWith('specs.') ? path : undefined;
}
/** The installation capability that receives site values: the first airfield capability, else the first capability. */
const siteCapability = (record: Extract<MilitaryRecord, { kind: 'installation' }>) =>
  Math.max(0, record.capabilities.findIndex((item) => item.aviation ?? item.category.toLowerCase() === 'airfield'));
function read(record: MilitaryRecord, path: string): unknown {
  let value: unknown = record;
  const parts = path.split('.');
  if (record.kind === 'installation' && parts[0] === 'capability') return record.capabilities[siteCapability(record)]?.[parts[1] as 'runwayMeters'];
  for (const part of parts) value = value && typeof value === 'object' ? (value as Record<string, unknown>)[part] : undefined;
  return value;
}
function write(record: Record<string, unknown>, path: string, value: unknown) {
  const parts = path.split('.');
  if (record.kind === 'installation' && parts[0] === 'capability') {
    const capabilities = [...(record.capabilities as Record<string, unknown>[])];
    const at = siteCapability(record as never);
    capabilities[at] = { ...(capabilities[at] ?? { category: 'Airfield', aviation: true, details: {} }), [parts[1]]: value };
    record.capabilities = capabilities;
    return;
  }
  let target = record;
  for (const part of parts.slice(0, -1)) { target[part] = { ...(target[part] as Record<string, unknown> ?? {}) }; target = target[part] as Record<string, unknown>; }
  target[parts.at(-1)!] = value;
}
/** Catalog value in the shape the template stores. */
function templateValue(record: MilitaryRecord, item: Characteristic, value: CatalogValue): unknown {
  if (item.curve) return value.curve?.map((point) => ({ knots: point.x, [item.curve!.y]: point.y }));
  if (record.kind === 'ship-class' && item.key === 'fuelType' && typeof value.value === 'string') return value.value;
  return value.value;
}
/** Characteristics a record holds as provisional gameplay or test values rather than researched facts. */
export function provisionalKeys(record: MilitaryRecord) {
  const keys = new Set<string>(record.kind === 'aircraft-type' ? record.specs.provisional ?? [] : []);
  const tag = record.additional.gameplay as { specs?: string[]; fuelProfile?: boolean; created?: boolean } | undefined;
  for (const key of tag?.specs ?? []) keys.add(key);
  if (tag?.fuelProfile) keys.add('fuelProfile');
  if (tag?.created && record.kind === 'capability-template') for (const key of ['runwayMeters', 'runwaySurface', 'aircraftCapacity']) keys.add(key);
  return keys;
}

/**
 * External fuel values describe one tank configuration. The template records that configuration, and values selected
 * from a different configuration than the external fuel capacity are not applied, so a mission never mixes them.
 */
function externalFuelConfiguration(record: Extract<MilitaryRecord, { kind: 'aircraft-type' }>, entry: CatalogEntry, changes: ApplyChange[]) {
  const configured = changes.filter((change) => characteristicByKey.get(change.key)?.condition === 'externalFuel' && change.action !== 'Not applicable');
  if (!configured.length) return;
  const configurationOf = (key: string) => entry.values[key]?.conditions?.externalFuel;
  const reference = configurationOf('externalFuelCapacityLitres') ?? configurationOf(configured[0].key);
  for (const change of configured) {
    const own = configurationOf(change.key);
    if (own === reference) continue;
    change.action = 'Not applicable';
    change.after = change.before;
    change.note = 'Selected for a different external fuel configuration (' + (own ?? 'unspecified') + ') than ' + (reference ?? 'the other external fuel values') + '.';
  }
  if (!reference || !configured.some((change) => change.action !== 'Not applicable')) return;
  const before = record.specs.externalFuelConfiguration;
  const keep = before !== undefined && before !== reference && configured.every((change) => change.action === 'Keep override' || change.action === 'Keep scenario value');
  changes.push({ key: 'externalFuelConfiguration', path: 'specs.externalFuelConfiguration', before, after: keep ? before : reference,
    action: before === reference ? 'Unchanged' : keep ? 'Keep scenario value' : before === undefined ? 'Set' : 'Update', status: entry.values.externalFuelCapacityLitres?.status ?? 'Reported' });
}

/** Scenario records an entry applies to: explicit links, then inventory references. Never by name similarity. */
function recordsFor(s: Scenario, entry: CatalogEntry, inventory: Map<string, string[]>, links: Record<string, string>) {
  const ids = new Set<string>();
  for (const record of s.military.records) if (linkOf(record)?.entryId === entry.id || links[record.id] === entry.id) ids.add(record.id);
  for (const ref of [...entry.inventoryIds, 'inv:' + entry.id]) for (const id of inventory.get(ref) ?? []) ids.add(id);
  return [...ids];
}

export function planCatalogApplication(s: Scenario, catalog: Catalog, options: ApplyOptions = {}): ApplyPlan {
  const records = s.military.records, byId = new Map(records.map((item) => [item.id, item]));
  const inventories = researchInventories(s);
  const inventory = new Map<string, string[]>();
  for (const inv of Object.values(inventories)) for (const item of inv.items) inventory.set(item.inventoryId, item.scenarioRecordIds);
  for (const [key, ids] of shipInventoryIds(records)) if (!inventory.has(key)) inventory.set(key, ids);
  const entries = catalog.entries.filter((entry) => !options.entryIds || options.entryIds.includes(entry.id));
  const targets: ApplyTarget[] = [], unlinked: ApplyPlan['unlinked'] = [];
  for (const entry of entries) {
    if (!targetOf[entry.entityType]) { unlinked.push({ entryId: entry.id, name: entry.name, reason: 'Reference only: mobility categories and resources inform gameplay rules.' }); continue; }
    const matched = recordsFor(s, entry, inventory, options.links ?? {}).filter((id) => !options.recordIds || options.recordIds.includes(id));
    const ships = matched.filter((id) => byId.get(id)?.kind === 'ship');
    let templates = matched.map((id) => byId.get(id)!).filter((record) => templateKinds.has(record.kind) && targetOf[entry.entityType] === record.kind ||
      (entry.entityType === 'installation' && record.kind === 'installation'));
    if (entry.entityType === 'ship-class' && ships.length && !templates.length) {
      const unclassified = ships.filter((id) => !(byId.get(id) as Extract<MilitaryRecord, { kind: 'ship' }>).templateId);
      if (!unclassified.length) {
        unlinked.push({ entryId: entry.id, name: entry.name, reason: 'The identified ships already have a ship class. Link that class template explicitly to apply this entry.' });
        continue;
      }
      // Ships identified as members of a class the scenario does not have yet: create the class template.
      const first = byId.get(unclassified[0]) as Extract<MilitaryRecord, { kind: 'ship' }>;
      const created = militaryRecordSchema.parse({ id: 'catalog:' + entry.id, kind: 'ship-class', name: entry.name, factionId: first.factionId,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), revision: crypto.randomUUID(), lastAction: 'import',
        source: catalog.name + ' v' + catalog.version, sourceId: entry.id, specs: {}, additional: {} });
      templates = [created];
    }
    if (!templates.length) { unlinked.push({ entryId: entry.id, name: entry.name, reason: 'No scenario template is linked or identified through inventory references.' }); continue; }
    for (const record of templates) {
      const link = linkOf(record), provisional = provisionalKeys(record);
      const changes: ApplyChange[] = [];
      for (const item of characteristicsFor(entry.entityType)) {
        const value = entry.values[item.key];
        const path = value && pathFor(record, item);
        if (!value || !path) continue;
        const before = read(record, path);
        if (value.status === 'Unknown' || value.status === 'Not applicable') {
          changes.push({ key: item.key, path, before, after: before, action: 'Not applicable', status: value.status });
          continue;
        }
        const after = templateValue(record, item, value);
        const marker = item.curve ? 'fuelProfile' : item.key;
        let action: ApplyAction;
        if (equal(before, after)) action = 'Unchanged';
        else if (before === undefined || (Array.isArray(before) && !before.length)) action = 'Set';
        else if (provisional.has(marker)) action = 'Replace provisional';
        else if (link && marker in link.values && equal(before, link.values[marker])) action = 'Update';
        else action = options.replaceScenarioValues ? 'Update' : link && marker in link.values ? 'Keep override' : 'Keep scenario value';
        changes.push({ key: item.key, path, before, after, action, status: value.status });
      }
      if (record.kind === 'aircraft-type') externalFuelConfiguration(record, entry, changes);
      const assignShips = record.kind === 'ship-class' ? ships.filter((id) => { const ship = byId.get(id); return ship?.kind === 'ship' && ship.templateId !== record.id && !ship.templateId; }) : undefined;
      const affected = records.filter((unit) => isEntity(unit) && (('templateId' in unit && unit.templateId === record.id) || unit.id === record.id ||
        (unit.kind === 'air' && unit.aircraft.some((row) => row.templateId === record.id)) ||
        (unit.kind === 'ground' && unit.equipment.some((row) => row.templateId === record.id)) ||
        (unit.kind === 'installation' && unit.capabilities.some((cap) => cap.templateId === record.id)))).map((unit) => unit.id);
      targets.push({ recordId: record.id, name: record.name, kind: record.kind, entryId: entry.id, created: !byId.has(record.id) || undefined, changes,
        assignShips: assignShips?.length ? assignShips : undefined, affectedUnits: [...new Set([...affected, ...(assignShips ?? [])])] });
    }
  }
  const changing = targets.filter((target) => target.changes.some((change) => ['Set', 'Replace provisional', 'Update'].includes(change.action)) || target.assignShips?.length);
  const units = new Set(changing.flatMap((target) => target.affectedUnits));
  const operations = affectedOperations(s, units, new Set(changing.map((target) => target.recordId)));
  const counts = { Set: 0, 'Replace provisional': 0, Update: 0, Unchanged: 0, 'Keep override': 0, 'Keep scenario value': 0, 'Not applicable': 0 } as Record<ApplyAction, number>;
  for (const target of targets) for (const change of target.changes) counts[change.action]++;
  return { catalogId: catalog.id, version: catalog.version, targets, unlinked, affectedUnits: units.size, operations, counts };
}

/** Movement orders, executions and air missions that depend on changed units or types and are not yet finished. */
function affectedOperations(s: Scenario, units: Set<string>, templates: Set<string>): AffectedOperation[] {
  const out: AffectedOperation[] = [];
  const byId = new Map(s.military.records.map((item) => [item.id, item]));
  const involves = (ids: string[]) => ids.some((id) => units.has(id));
  for (const order of s.orders) {
    if (order.status === 'Cancelled') continue;
    if (involves([order.subjectId, ...(order.snapshot?.participantIds ?? [])])) {
      const execution = s.executions?.find((item) => item.orderId === order.id && !['Cancelled', 'Completed'].includes(item.status));
      out.push(execution ? { type: 'Movement execution', id: execution.id, name: order.name, status: execution.status, reason: 'A participant\'s template changes; the execution stops for review instead of recalculating progress.' }
        : { type: 'Movement order', id: order.id, name: order.name, status: order.status, reason: 'A participant\'s template changes; the order must be refreshed and reassessed.' });
    }
  }
  for (const mission of s.aviation?.missions ?? []) {
    if (['Completed', 'Cancelled'].includes(mission.status)) continue;
    const squadrons = mission.allocations.map((item) => item.unitId);
    const types = mission.allocations.map((item) => item.templateId);
    const squadronTypes = squadrons.flatMap((id) => { const unit = byId.get(id); return unit?.kind === 'air' ? unit.aircraft.map((row) => row.templateId) : []; });
    if (involves([...squadrons, mission.originId, mission.recoveryId, ...(mission.alternateRecoveryId ? [mission.alternateRecoveryId] : [])]) ||
      [...types, ...squadronTypes].some((id) => templates.has(id)))
      out.push({ type: 'Air mission', id: mission.id, name: mission.name, status: mission.status, reason: 'Aircraft or host characteristics change; review before it continues. Committed progress is not recalculated.' });
  }
  return out;
}

/** Apply a plan. Returns the scenario with one journal event; affected air missions receive a review diagnostic. */
export function applyCatalog(s: Scenario, catalog: Catalog, options: ApplyOptions & { actor?: string; reason?: string } = {}) {
  const plan = planCatalogApplication(s, catalog, options);
  const at = new Date().toISOString();
  const writes = new Set<ApplyAction>(['Set', 'Replace provisional', 'Update']);
  const byTarget = new Map(plan.targets.map((target) => [target.recordId, target]));
  const assign = new Map(plan.targets.flatMap((target) => (target.assignShips ?? []).map((ship) => [ship, target.recordId] as const)));
  const created = plan.targets.filter((target) => target.created);
  const records = [...s.military.records, ...created.map((target) => militaryRecordSchema.parse({ id: target.recordId, kind: 'ship-class', name: target.name,
    factionId: (s.military.records.find((item) => item.id === target.assignShips?.[0]) as { factionId?: string } | undefined)?.factionId,
    createdAt: at, updatedAt: at, revision: crypto.randomUUID(), lastAction: 'import', source: catalog.name + ' v' + catalog.version, sourceId: target.entryId, specs: {}, additional: {} }))]
    .map((record) => {
      const target = byTarget.get(record.id);
      if (assign.has(record.id) && record.kind === 'ship')
        return militaryRecordSchema.parse({ ...record, templateId: assign.get(record.id), updatedAt: at, revision: crypto.randomUUID(), lastAction: 'edit' });
      if (!target) return record;
      const next = structuredClone(record) as Record<string, unknown> & MilitaryRecord;
      const link = linkOf(record);
      const values: Record<string, unknown> = { ...link?.values }, statuses: Record<string, CatalogValue['status']> = { ...link?.statuses };
      const replaced: string[] = [];
      const overrides = new Set(link?.overrides ?? []);
      for (const change of target.changes) {
        const marker = change.path.endsWith('fuelProfile') ? 'fuelProfile' : change.key;
        statuses[marker] = change.status;
        if (change.action === 'Keep override' || change.action === 'Keep scenario value') { overrides.add(marker); continue; }
        if (!writes.has(change.action)) { if (change.action === 'Unchanged') values[marker] = change.after; continue; }
        write(next, change.path, change.after);
        values[marker] = change.after;
        overrides.delete(marker);
        if (change.action === 'Replace provisional') replaced.push(marker);
      }
      if (replaced.length && next.kind === 'aircraft-type') {
        const left = (next.specs.provisional ?? []).filter((key) => !replaced.includes(key));
        next.specs = { ...next.specs, provisional: left.length ? left : undefined };
      }
      const tag = next.additional.gameplay as { specs?: string[]; fuelProfile?: boolean } | undefined;
      const additional: Record<string, unknown> = { ...next.additional };
      if (tag && replaced.length) additional.gameplay = { ...tag, specs: tag.specs?.filter((key) => !replaced.includes(key)), fuelProfile: replaced.includes('fuelProfile') ? undefined : tag.fuelProfile };
      additional.catalog = { catalogId: catalog.id, entryId: target.entryId, version: catalog.version, appliedAt: at, values, statuses,
        overrides: overrides.size ? [...overrides].sort() : undefined } satisfies CatalogLink;
      return militaryRecordSchema.parse({ ...next, additional, updatedAt: at, revision: crypto.randomUUID(), lastAction: 'import' });
    });
  const military = { ...s.military, records };
  validateMilitary(military);
  const missions = new Set(plan.operations.filter((item) => item.type === 'Air mission').map((item) => item.id));
  const note = 'Reference catalog ' + catalog.name + ' v' + catalog.version + ' changed aircraft or host characteristics. Review this mission before it continues.';
  const aviation = s.aviation && missions.size ? { ...s.aviation, revision: crypto.randomUUID(), missions: s.aviation.missions.map((mission) => missions.has(mission.id)
    ? { ...mission, diagnostics: [...new Set([...mission.diagnostics, note])], revision: crypto.randomUUID(), updatedAt: at } : mission) } : s.aviation;
  const event = describeTransaction(s.military, military, { scenarioId: s.id, campaignDate: s.campaignDate, type: 'Template modification', reason: options.reason,
    summary: 'Reference catalog · ' + catalog.name + ' v' + catalog.version + ' applied to ' + plan.targets.length + ' templates' });
  const journal = event ? [...s.journal, { ...compact(event), actor: options.actor ?? event.actor }] : s.journal;
  return { scenario: { ...s, military, aviation, journal }, plan };
}

/** Journal only the catalog link of `additional`, not the unchanged source rows beside it. */
function compact<T extends { changes: { fields: Record<string, { before?: unknown; after?: unknown }> }[] }>(event: T): T {
  const pick = (value: unknown) => (value as Record<string, unknown> | undefined)?.catalog;
  return { ...event, changes: event.changes.map((change) => {
    const { additional, ...fields } = change.fields;
    return additional ? { ...change, fields: { ...fields, catalog: { before: pick(additional.before), after: pick(additional.after) } } } : change;
  }) };
}

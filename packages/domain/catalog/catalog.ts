import { z } from 'zod';
import { characteristicByKey, catalogEntityTypes } from './dictionary.js';
import { catalogIdPattern, conditionsSchema, confidenceLevels, identificationStatuses, researchSourceSchema, valueStatuses, observationSchema,
  type NormalizedObservation, type ValidatedDataset } from './research.js';

/**
 * The reusable military reference catalog (`pacific-atlas-catalog`, version 1). It is independent of scenarios: an
 * entry describes a type, class, template or site, never a deployment, quantity, readiness, damage or inventory.
 *
 * Each characteristic has one selected value plus every observation received for it. Imports are atomic: a commit
 * produces a new catalog version and a history record holding the before and after values, so an import can be
 * reverted while nothing newer has changed the same values. Scenarios copy values when they apply the catalog, so
 * updating the catalog never alters an existing campaign.
 */
export const catalogFormat = 'pacific-atlas-catalog';
const id = z.string().regex(catalogIdPattern);
const scalar = z.union([z.number().finite(), z.string(), z.boolean(), z.null()]);
export const valueSchema = z.object({
  value: scalar, unit: z.string().optional(), status: z.enum(valueStatuses), confidence: z.enum(confidenceLevels).optional(),
  /** Speed curves (fuel consumption) are kept as points; `value` then holds the point count. */
  curve: z.array(z.object({ x: z.number().finite(), y: z.number().finite() })).optional(),
  observationIds: z.array(z.string()).default([]), version: z.number().int().nonnegative(), datasetId: z.string().optional(),
  /** Conditions of the selected observation, for characteristics that describe one configuration (external fuel). */
  conditions: conditionsSchema.optional(),
}).strict();
export type CatalogValue = z.infer<typeof valueSchema>;
const storedObservation = observationSchema.extend({ id: z.string(), canonical: scalar, canonicalUnit: z.string().optional(), datasetId: z.string() });
export type StoredObservation = z.infer<typeof storedObservation>;
export const catalogEntrySchema = z.object({
  id, entityType: z.enum(catalogEntityTypes), name: z.string().trim().min(1), variant: z.string().optional(), variantOf: id.optional(),
  nationality: z.string().optional(), aliases: z.array(z.string()).default([]), inventoryIds: z.array(z.string()).default([]),
  identification: z.object({ status: z.enum(identificationStatuses), note: z.string().optional() }).optional(), notes: z.string().optional(),
  values: z.record(valueSchema).default({}), observations: z.array(storedObservation).default([]),
  createdVersion: z.number().int().nonnegative(), updatedVersion: z.number().int().nonnegative(),
}).strict();
export type CatalogEntry = z.infer<typeof catalogEntrySchema>;
const change = z.object({ entryId: id, key: z.string(), before: valueSchema.optional(), after: valueSchema.optional() });
export const importRecordSchema = z.object({
  version: z.number().int().positive(), datasetId: z.string(), title: z.string(), at: z.string().datetime(), actor: z.string(),
  strategy: z.string(), reason: z.string().optional(), createdEntries: z.array(id).default([]), changes: z.array(change).default([]),
  observations: z.number().int().nonnegative(), revertedAt: z.string().datetime().optional(), revertOf: z.number().int().optional(),
}).strict();
export type ImportRecord = z.infer<typeof importRecordSchema>;
export const catalogSchema = z.object({
  format: z.literal(catalogFormat), formatVersion: z.literal(1),
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,119}$/), name: z.string().trim().min(1), version: z.number().int().nonnegative(),
  updatedAt: z.string().datetime(),
  sources: z.array(researchSourceSchema.extend({ datasetId: z.string() })).default([]),
  entries: z.array(catalogEntrySchema).default([]),
  history: z.array(importRecordSchema).default([]),
}).strict();
export type Catalog = z.infer<typeof catalogSchema>;

export const emptyCatalog = (catalogId = 'pacific-atlas-reference', name = 'Pacific Atlas military reference catalog'): Catalog =>
  ({ format: catalogFormat, formatVersion: 1, id: catalogId, name, version: 0, updatedAt: new Date(0).toISOString(), sources: [], entries: [], history: [] });
export const parseCatalog = (input: unknown) => catalogSchema.parse(input);

/** Import strategies. Only `overwrite` replaces researched values, and it needs explicit approval. */
export const importStrategies = {
  'add-only': 'Add missing values only. Keep every existing value.',
  upgrade: 'Add missing values and replace Unknown values and estimates with reported values. Keep other existing values.',
  overwrite: 'Replace differing existing values with the incoming selection. Requires explicit approval.',
  'evidence-only': 'Store the observations as evidence and change no selected values.',
} as const;
export type ImportStrategy = keyof typeof importStrategies;

export type MatchState = 'Matched' | 'New' | 'Ambiguous';
export type ValueAction = 'Add' | 'Unchanged' | 'Replace' | 'Conflict' | 'Keep' | 'Evidence';
export type PlannedValue = { key: string; action: ValueAction; before?: CatalogValue; after?: CatalogValue; reason: string; disagreement?: boolean };
export type PlannedEntry = {
  incomingId: string; name: string; state: MatchState; targetId?: string; candidates: { id: string; name: string; reason: string }[];
  values: PlannedValue[]; observations: number; warnings: string[];
};
export type ImportPlan = { datasetId: string; title: string; errors: string[]; warnings: string[]; entries: PlannedEntry[];
  counts: Record<'new' | 'matched' | 'ambiguous' | 'add' | 'replace' | 'conflict' | 'unchanged' | 'observations', number>; committable: boolean };
export type ImportDecisions = {
  strategy: ImportStrategy;
  /** Approves `overwrite` and per-value replacements of researched values. */
  approveOverwrite?: boolean;
  /** Resolve an ambiguous or new entry: `new` creates it, an existing ID merges into that entry. */
  matches?: Record<string, 'new' | string>;
  /** Per value: keep the existing value or replace it, keyed by `<targetId>|<characteristic>`. */
  values?: Record<string, 'keep' | 'replace'>;
};

const confidenceRank = { High: 3, Medium: 2, Low: 1 } as const;
const statusRank = { Reported: 2, Estimate: 1, Unknown: 0, 'Not applicable': 0 } as const;
const norm = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const same = (a?: CatalogValue, b?: CatalogValue) => !!a && !!b && a.status === b.status && JSON.stringify(a.value) === JSON.stringify(b.value) &&
  JSON.stringify(a.curve ?? null) === JSON.stringify(b.curve ?? null);

/** Pick the incoming value for one characteristic from a dataset's observations. All observations are retained regardless. */
export function selectValue(key: string, observations: NormalizedObservation[], version: number, datasetId: string): { value?: CatalogValue; disagreement: boolean; configurations?: number } {
  const definition = characteristicByKey.get(key);
  const usable = observations.filter((item) => item.valueStatus === 'Reported' || item.valueStatus === 'Estimate');
  if (definition?.curve) {
    const points = new Map<number, NormalizedObservation[]>();
    for (const item of usable) { const x = item.conditions!.speedKnots!; points.set(x, [...(points.get(x) ?? []), item]); }
    if (!points.size) return selectStatus(observations, version, datasetId);
    let disagreement = false;
    const curve = [...points].sort((a, b) => a[0] - b[0]).map(([x, items]) => {
      const best = rank(items);
      if (new Set(items.map((item) => item.canonical)).size > 1) disagreement = true;
      return { x, y: best.canonical as number };
    });
    const ids = [...points.values()].flat().map((item) => item.id);
    const all = [...points.values()].flat();
    return { disagreement, value: { value: curve.length, unit: definition.unit, status: all.every((item) => item.valueStatus === 'Reported') ? 'Reported' : 'Estimate',
      confidence: rank(all).confidence, curve, observationIds: ids, version, datasetId } };
  }
  if (!usable.length) return selectStatus(observations, version, datasetId);
  const best = rank(usable);
  // Configuration-specific characteristics: observations of other configurations are different facts, not disagreement.
  const condition = definition?.condition;
  const peers = condition ? usable.filter((item) => item.conditions?.[condition] === best.conditions?.[condition]) : usable;
  const configurations = condition ? new Set(usable.map((item) => item.conditions?.[condition])).size : 1;
  const disagreement = new Set(peers.map((item) => JSON.stringify(item.canonical))).size > 1;
  return { disagreement, configurations, value: { value: best.canonical, unit: best.canonicalUnit, status: best.valueStatus, confidence: best.confidence,
    observationIds: peers.filter((item) => JSON.stringify(item.canonical) === JSON.stringify(best.canonical)).map((item) => item.id), version, datasetId,
    ...(condition && best.conditions?.[condition] ? { conditions: { [condition]: best.conditions[condition] } } : {}) } };
}
function selectStatus(observations: NormalizedObservation[], version: number, datasetId: string) {
  const item = observations.find((o) => o.valueStatus === 'Not applicable') ?? observations.find((o) => o.valueStatus === 'Unknown');
  return { disagreement: false, value: item ? { value: null, status: item.valueStatus, confidence: item.confidence, observationIds: [item.id], version, datasetId } as CatalogValue : undefined };
}
const rank = (items: NormalizedObservation[]) => [...items].sort((a, b) => statusRank[b.valueStatus] - statusRank[a.valueStatus] ||
  confidenceRank[b.confidence] - confidenceRank[a.confidence])[0];

/** Whether an incoming value may replace an existing one under a strategy without a per-value decision. */
function automatic(strategy: ImportStrategy, before: CatalogValue, after: CatalogValue) {
  if (strategy === 'evidence-only' || strategy === 'add-only') return false;
  if (strategy === 'overwrite') return true;
  if (after.status === 'Unknown' || after.status === 'Not applicable') return false;
  return before.status === 'Unknown' || (before.status === 'Estimate' && after.status === 'Reported');
}

/**
 * Match a validated dataset against the catalog and plan every change. Matching uses the catalog ID only. Entries
 * whose name, alias or inventory reference coincides with a different existing entry are reported as ambiguous and
 * need an explicit decision: similar names never merge automatically.
 */
export function planImport(catalog: Catalog, validated: ValidatedDataset, decisions: ImportDecisions): ImportPlan {
  const errors = validated.issues.filter((item) => item.level === 'error').map((item) => (item.path ? item.path + ': ' : '') + item.message);
  const warnings = validated.issues.filter((item) => item.level === 'warning').map((item) => (item.path ? item.path + ': ' : '') + item.message);
  const datasetId = validated.dataset?.datasetId ?? '', version = catalog.version + 1;
  if (catalog.history.some((item) => item.datasetId === datasetId && !item.revertedAt))
    warnings.push('Dataset ' + datasetId + ' was imported before. Its observations will be added again under the same IDs only if they changed.');
  const byId = new Map(catalog.entries.map((entry) => [entry.id, entry]));
  const entries = validated.entries.map((entry): PlannedEntry => {
    const names = new Set([entry.name, ...entry.aliases].map(norm));
    const candidates = catalog.entries.filter((other) => other.id !== entry.catalogId).flatMap((other) => {
      const reasons: string[] = [];
      if ([other.name, ...other.aliases].some((name) => names.has(norm(name)))) reasons.push('same name or alias');
      const shared = other.inventoryIds.filter((item) => entry.inventoryIds.includes(item));
      if (shared.length) reasons.push('identifies the same inventory item (' + shared.slice(0, 3).join(', ') + ')');
      return reasons.length && other.entityType === entry.entityType ? [{ id: other.id, name: other.name, reason: reasons.join('; ') }] : [];
    });
    const decision = decisions.matches?.[entry.catalogId];
    let state: MatchState = byId.has(entry.catalogId) ? 'Matched' : candidates.length ? 'Ambiguous' : 'New';
    let targetId = state === 'Matched' ? entry.catalogId : state === 'New' ? entry.catalogId : undefined;
    if (state !== 'Matched' && decision) {
      if (decision === 'new') { state = 'New'; targetId = entry.catalogId; }
      else if (byId.has(decision)) { state = 'Matched'; targetId = decision; }
    }
    const target = targetId ? byId.get(targetId) : undefined;
    const entryWarnings: string[] = [];
    if (target && target.entityType !== entry.entityType) entryWarnings.push('Entity type differs from the matched entry (' + target.entityType + ').');
    if (entry.variantOf && !byId.has(entry.variantOf) && !validated.entries.some((other) => other.catalogId === entry.variantOf))
      entryWarnings.push('variantOf names ' + entry.variantOf + ', which is not in the catalog or dataset.');
    const keys = [...new Set(entry.observations.map((item) => item.characteristic))];
    const values = keys.map((key): PlannedValue => {
      const { value: after, disagreement, configurations } = selectValue(key, entry.observations.filter((item) => item.characteristic === key), version, datasetId);
      const before = target?.values[key];
      const choice = decisions.values?.[(targetId ?? entry.catalogId) + '|' + key];
      const note = (disagreement ? ' Sources disagree; the highest ranked observation is selected and all are kept.' : '') +
        ((configurations ?? 1) > 1 ? ' ' + configurations + ' configurations observed; ' + (after?.conditions?.externalFuel ?? 'one') + ' is selected and all are kept.' : '');
      if (!after) return { key, action: 'Evidence', before, reason: 'Observations kept as evidence only.' };
      if (decisions.strategy === 'evidence-only') return { key, action: 'Evidence', before, after, reason: 'Evidence-only import.' + note, disagreement };
      if (!before) return { key, action: 'Add', after, reason: 'No existing value.' + note, disagreement };
      if (same(before, after)) return { key, action: 'Unchanged', before, after, reason: 'Same value.', disagreement };
      if (choice === 'keep') return { key, action: 'Keep', before, after, reason: 'Kept by administrator decision.' + note, disagreement };
      if ((choice === 'replace' || decisions.strategy === 'overwrite') && !decisions.approveOverwrite && before.status !== 'Unknown')
        return { key, action: 'Conflict', before, after, reason: 'Replacing an existing ' + before.status.toLowerCase() + ' value needs explicit approval.' + note, disagreement };
      if (choice === 'replace' || automatic(decisions.strategy, before, after))
        return { key, action: 'Replace', before, after, reason: 'Replaces ' + before.status.toLowerCase() + ' value.' + note, disagreement };
      return { key, action: 'Conflict', before, after, reason: 'Differs from the existing ' + before.status.toLowerCase() + ' value. Choose keep or replace.' + note, disagreement };
    });
    return { incomingId: entry.catalogId, name: entry.name, state, targetId, candidates, values, observations: entry.observations.length, warnings: entryWarnings };
  });
  const count = (action: ValueAction) => entries.reduce((n, entry) => n + entry.values.filter((value) => value.action === action).length, 0);
  const counts = { new: entries.filter((item) => item.state === 'New').length, matched: entries.filter((item) => item.state === 'Matched').length,
    ambiguous: entries.filter((item) => item.state === 'Ambiguous').length, add: count('Add'), replace: count('Replace'), conflict: count('Conflict'),
    unchanged: count('Unchanged'), observations: entries.reduce((n, entry) => n + entry.observations, 0) };
  // Unresolved conflicts keep the existing value; ambiguous matches must be resolved first.
  return { datasetId, title: validated.dataset?.title ?? '', errors, warnings, entries, counts, committable: !errors.length && !counts.ambiguous && !!validated.dataset };
}

/** Commit a plan atomically, producing the next catalog version. Unresolved conflicts keep the existing value. */
export function commitImport(catalog: Catalog, validated: ValidatedDataset, decisions: ImportDecisions, meta: { actor: string; reason?: string; at?: string }): Catalog {
  const plan = planImport(catalog, validated, decisions);
  if (!plan.committable) throw Error(plan.errors[0] ?? (plan.counts.ambiguous ? 'Resolve ambiguous matches before importing.' : 'The dataset cannot be imported.'));
  const dataset = validated.dataset!, version = catalog.version + 1, at = meta.at ?? new Date().toISOString();
  const entries = new Map(catalog.entries.map((entry) => [entry.id, structuredClone(entry)]));
  const created: string[] = [], changes: ImportRecord['changes'] = [];
  for (const [index, planned] of plan.entries.entries()) {
    const incoming = validated.entries[index];
    const targetId = planned.targetId!;
    let entry = entries.get(targetId);
    if (!entry) {
      entry = { id: targetId, entityType: incoming.entityType, name: incoming.name, variant: incoming.variant, variantOf: incoming.variantOf,
        nationality: incoming.nationality, aliases: [], inventoryIds: [], identification: incoming.identification, notes: incoming.notes,
        values: {}, observations: [], createdVersion: version, updatedVersion: version };
      entries.set(targetId, entry);
      created.push(targetId);
    }
    const aliasSet = new Set(entry.aliases.map(norm));
    for (const alias of [...(incoming.catalogId !== targetId ? [incoming.name] : []), ...incoming.aliases])
      if (!aliasSet.has(norm(alias)) && norm(alias) !== norm(entry.name)) { entry.aliases.push(alias); aliasSet.add(norm(alias)); }
    entry.inventoryIds = [...new Set([...entry.inventoryIds, ...incoming.inventoryIds])];
    if (incoming.identification && (!entry.identification || created.includes(targetId) || decisions.strategy === 'overwrite')) entry.identification = incoming.identification;
    if (incoming.variantOf && !entry.variantOf) entry.variantOf = incoming.variantOf;
    const known = new Set(entry.observations.map((item) => item.id));
    for (const item of incoming.observations) if (!known.has(item.id)) entry.observations.push({ ...item, datasetId: dataset.datasetId });
    for (const value of planned.values) {
      if (value.action !== 'Add' && value.action !== 'Replace') continue;
      changes.push({ entryId: targetId, key: value.key, before: entry.values[value.key], after: value.after });
      entry.values[value.key] = value.after!;
    }
    entry.updatedVersion = version;
  }
  const sourceKeys = new Set(catalog.sources.map((item) => item.datasetId + '|' + item.id));
  const sources = [...catalog.sources, ...dataset.sources.filter((item) => !sourceKeys.has(dataset.datasetId + '|' + item.id)).map((item) => ({ ...item, datasetId: dataset.datasetId }))];
  const record: ImportRecord = { version, datasetId: dataset.datasetId, title: dataset.title, at, actor: meta.actor, strategy: decisions.strategy,
    reason: meta.reason, createdEntries: created, changes, observations: plan.counts.observations };
  return catalogSchema.parse({ ...catalog, version, updatedAt: at, sources, entries: [...entries.values()].sort((a, b) => a.id.localeCompare(b.id)),
    history: [...catalog.history, record] });
}

/**
 * Revert an import as a new version. Values are restored only where they still equal what the import set, and
 * entries it created are removed only when nothing else has changed them since. Anything else is reported.
 */
export function revertImport(catalog: Catalog, version: number, meta: { actor: string; reason?: string; at?: string }) {
  const record = catalog.history.find((item) => item.version === version);
  if (!record) throw Error('No import with version ' + version + '.');
  if (record.revertedAt) throw Error('That import has already been reverted.');
  const at = meta.at ?? new Date().toISOString(), next = catalog.version + 1;
  const blocked: string[] = [];
  const entries = new Map(catalog.entries.map((entry) => [entry.id, structuredClone(entry)]));
  const changes: ImportRecord['changes'] = [];
  for (const change of [...record.changes].reverse()) {
    const entry = entries.get(change.entryId);
    if (!entry) continue;
    if (!same(entry.values[change.key], change.after)) { blocked.push(change.entryId + ' · ' + change.key + ' changed after the import.'); continue; }
    changes.push({ entryId: change.entryId, key: change.key, before: entry.values[change.key], after: change.before });
    if (change.before) entry.values[change.key] = change.before; else delete entry.values[change.key];
  }
  for (const entry of entries.values()) {
    entry.observations = entry.observations.filter((item) => item.datasetId !== record.datasetId || catalog.history.some((other) =>
      other.version !== version && other.datasetId === record.datasetId && !other.revertedAt));
  }
  const removed: string[] = [];
  for (const entryId of record.createdEntries) {
    const entry = entries.get(entryId);
    if (entry && !Object.keys(entry.values).length && !entry.observations.length) { entries.delete(entryId); removed.push(entryId); }
    else if (entry) blocked.push(entryId + ' was changed by a later import and is kept.');
  }
  const history = catalog.history.map((item) => item.version === version ? { ...item, revertedAt: at } : item);
  const revert: ImportRecord = { version: next, datasetId: record.datasetId, title: 'Revert: ' + record.title, at, actor: meta.actor, strategy: 'revert',
    reason: meta.reason, createdEntries: [], changes, observations: 0, revertOf: version };
  const sources = catalog.sources.filter((item) => item.datasetId !== record.datasetId || [...entries.values()].some((entry) => entry.observations.some((o) => o.datasetId === item.datasetId)));
  return { catalog: catalogSchema.parse({ ...catalog, version: next, updatedAt: at, sources, entries: [...entries.values()], history: [...history, revert] }), blocked, removed };
}

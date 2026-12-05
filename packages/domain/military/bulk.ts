import { z } from 'zod';
import type { Scenario } from '../model.js';
import { describeTransaction } from './journal.js';
import { descendants, organizationIndex, type Perspective } from './organization.js';
import { validateMilitary } from './operations.js';
import { isEntity, isManaged, militaryRecordSchema, recordId, recordMetadata, resourceProfile, statuses,
  type Military, type MilitaryRecord } from './schema.js';
import { resourceDefinition, unitFactor } from '../resources/definitions.js';
import { entityIndex, resourceState } from '../resources/catalog.js';

/**
 * Bulk administrative editing. A request names a selection (explicit records, a filter and organizational or physical
 * branches) and a set of field changes. `previewBulk` resolves the selection and lists every affected record with its
 * proposed values; `applyBulk` re-resolves, checks that no affected record changed since the preview and commits all
 * changes as one validated, journalled transaction (one undo step locally, one revision in shared mode).
 */
const nullableId = recordId.nullable().optional();
export const bulkSelectionSchema = z.object({
  ids: z.array(recordId).max(20000).default([]),
  filter: z.object({
    kinds: z.array(z.string()).optional(), factionId: recordId.optional(), echelons: z.array(z.string()).optional(),
    commandId: recordId.optional(), status: z.enum(statuses).optional(), query: z.string().max(240).optional(),
  }).strict().optional(),
  /**
   * Organizational branches follow administrative, operational or command assignments. Physical branches follow
   * attachments (formation-relative and hosted positions): the participants that physically move with the root.
   */
  branches: z.array(z.object({
    rootId: recordId, relation: z.enum(['Organizational', 'Physical']),
    perspective: z.enum(['Administrative', 'Operational', 'Command']).default('Administrative'), includeRoot: z.boolean().default(true),
  }).strict()).max(200).default([]),
}).strict();
export type BulkSelection = z.infer<typeof bulkSelectionSchema>;

const inventoryEdit = z.object({
  resourceId: recordId, mode: z.enum(['set', 'add', 'fill', 'unknown']).default('set'),
  quantity: z.number().finite().nonnegative().optional(), capacity: z.number().finite().nonnegative().optional(),
  reserve: z.number().finite().nonnegative().optional(),
}).strict();
export const bulkChangeSchema = z.object({
  /** Ground units take ground templates; ships take ship classes. `null` clears the assignment. */
  templateId: nullableId,
  /** Entity-level mobility profile (ground). `null` returns the unit to its template default. */
  mobilityProfileId: nullableId,
  /** Entity-level resource profile. `null` returns the entity to its template's profile. */
  resourceProfile: resourceProfile.nullable().optional(),
  inventories: z.array(inventoryEdit).max(20).optional(),
  /** Aviation units: operational aircraft as a share of present aircraft, per aircraft type, rounded down. */
  aircraftAvailability: z.object({ operationalPercent: z.number().min(0).max(100) }).strict().optional(),
  status: z.enum(statuses).optional(),
  parentId: nullableId, operationalId: nullableId, commandId: nullableId,
}).strict().refine((change) => Object.values(change).some((value) => value !== undefined), 'Choose at least one change.');
export type BulkChange = z.infer<typeof bulkChangeSchema>;

export const bulkRequestSchema = z.object({
  selection: bulkSelectionSchema, change: bulkChangeSchema, reason: z.string().trim().max(1000).optional(),
  /** Record revisions the preview was based on. Applying fails if any affected record changed since. */
  basis: z.record(z.string()).optional(),
}).strict();
export type BulkRequest = z.infer<typeof bulkRequestSchema>;

export type BulkRow = { id: string; name: string; kind: MilitaryRecord['kind']; revision: string; via: string[];
  fields: Record<string, { before: unknown; after: unknown }>; skipped?: string };
export type BulkPreview = { rows: BulkRow[]; affected: number; skipped: number; warnings: string[]; basis: Record<string, string>; next: Military };

export class BulkConflict extends Error {}

const children = (records: MilitaryRecord[]) => {
  const map = new Map<string, MilitaryRecord[]>();
  for (const record of records) {
    if (!isEntity(record)) continue;
    const parent = record.position.mode === 'hosted' ? record.position.hostId
      : record.position.mode === 'formation-relative' ? record.position.formationId : undefined;
    if (!parent) continue;
    if (!map.has(parent)) map.set(parent, []);
    map.get(parent)!.push(record);
  }
  return map;
};

/** Resolve a selection to record IDs, each with the reasons it was selected. Unknown IDs are rejected. */
export function resolveSelection(military: Military, selection: BulkSelection): Map<string, string[]> {
  const index = organizationIndex(military.records);
  const result = new Map<string, string[]>();
  const add = (id: string, why: string) => result.set(id, [...(result.get(id) ?? []), why]);
  for (const id of selection.ids) {
    if (!index.byId.has(id)) throw Error('A selected record is unavailable: ' + id + '.');
    add(id, 'Selected');
  }
  const filter = selection.filter;
  if (filter) {
    const term = filter.query?.trim().toLowerCase();
    for (const record of military.records) {
      if (filter.kinds?.length && !filter.kinds.includes(record.kind)) continue;
      if (filter.factionId && !('factionId' in record && record.factionId === filter.factionId)) continue;
      if (filter.echelons?.length && !('echelon' in record && record.echelon && filter.echelons.includes(record.echelon))) continue;
      if (filter.commandId && !(isManaged(record) && record.commandId === filter.commandId)) continue;
      if (filter.status && !(isEntity(record) && record.status === filter.status)) continue;
      if (term && ![record.name, record.shortName, 'designation' in record ? record.designation : undefined]
        .some((part) => part?.toLowerCase().includes(term))) continue;
      add(record.id, 'Filter');
    }
  }
  const physical = selection.branches.some((item) => item.relation === 'Physical') ? children(military.records) : undefined;
  for (const branch of selection.branches) {
    const root = index.byId.get(branch.rootId);
    if (!root) throw Error('A selected branch root is unavailable: ' + branch.rootId + '.');
    const label = (branch.relation === 'Physical' ? 'Physically attached to ' : branch.perspective + ' branch of ') + root.name;
    if (branch.includeRoot) add(root.id, label);
    const members = branch.relation === 'Physical' ? descendants(root.id, physical!)
      : descendants(root.id, index.children(branch.perspective as Perspective));
    for (const member of members) add(member.id, label);
  }
  return result;
}

const indexes = new WeakMap<MilitaryRecord[], ReturnType<typeof entityIndex>>();
const indexFor = (records: MilitaryRecord[]) => {
  let index = indexes.get(records);
  if (!index) indexes.set(records, index = entityIndex(records));
  return index;
};

function inventoryRows(military: Military, record: Extract<MilitaryRecord, { inventories: unknown }>, edits: NonNullable<BulkChange['inventories']>) {
  let inventories = record.inventories;
  const index = indexFor(military.records);
  for (const edit of edits) {
    const definition = resourceDefinition(edit.resourceId, military.settings);
    if (!definition) throw Error('Unknown resource: ' + edit.resourceId + '. Define it in the military settings first.');
    const at = inventories.findIndex((row) => row.resourceId === edit.resourceId);
    const row = inventories[at] ?? { resource: definition.name, resourceId: definition.id, unit: definition.unit };
    const factor = unitFactor(definition, row.unit) ?? 1;
    const capacity = edit.capacity !== undefined ? edit.capacity / factor : row.capacity;
    // Without an entity-level capacity, the template's resource profile supplies it (as in single-entity replenishment).
    const inherited = resourceState(record as never, edit.resourceId, index, military.settings)?.capacity;
    const limit = capacity ?? (inherited !== undefined ? inherited / factor : undefined);
    let quantity = row.quantity;
    if (edit.mode === 'unknown') quantity = undefined;
    else if (edit.mode === 'fill') {
      if (limit === undefined) throw Error(record.name + ': the capacity of ' + definition.name + ' is unknown. Enter a capacity or a quantity.');
      quantity = limit;
    } else if (edit.quantity !== undefined) {
      if (edit.mode === 'add' && row.quantity === undefined) throw Error(record.name + ': the current ' + definition.name + ' quantity is unknown. Set a quantity instead of adding.');
      quantity = (edit.mode === 'add' ? row.quantity! : 0) + edit.quantity / factor;
    }
    if (quantity !== undefined && limit !== undefined && quantity > limit + 1e-9 && !row.capacityException)
      throw Error(record.name + ': ' + definition.name + ' would exceed its capacity of ' + limit + ' ' + row.unit + '.');
    const next = { ...row, quantity, capacity, reserve: edit.reserve !== undefined ? edit.reserve / factor : row.reserve };
    inventories = at < 0 ? [...inventories, next] : inventories.map((item, i) => i === at ? next : item);
  }
  return inventories;
}

/** The patch for one record, or the reason the change does not apply to it. */
function patchFor(military: Military, record: MilitaryRecord, change: BulkChange, profiles: Set<string> | undefined):
  { patch: Record<string, unknown> } | { skipped: string } {
  const patch: Record<string, unknown> = {};
  const skip: string[] = [];
  const byId = organizationIndex(military.records).byId;
  if (change.templateId !== undefined) {
    const expected = record.kind === 'ground' ? 'ground-template' : record.kind === 'ship' ? 'ship-class' : undefined;
    if (!expected) skip.push('templates apply to ground units and ships');
    else if (change.templateId !== null && byId.get(change.templateId)?.kind !== expected)
      throw Error('Choose a ' + (expected === 'ground-template' ? 'ground template' : 'ship class') + ' for ' + record.name + '.');
    else patch.templateId = change.templateId ?? undefined;
  }
  if (change.mobilityProfileId !== undefined) {
    if (record.kind !== 'ground') skip.push('mobility profiles apply to ground units');
    else if (change.mobilityProfileId !== null && profiles && !profiles.has(change.mobilityProfileId))
      throw Error('The mobility profile ' + change.mobilityProfileId + ' does not exist.');
    else patch.mobilityProfileId = change.mobilityProfileId ?? undefined;
  }
  if (change.resourceProfile !== undefined) {
    if (!isEntity(record)) skip.push('resource profiles apply to positioned entities');
    else {
      for (const rule of change.resourceProfile?.rules ?? []) if (!resourceDefinition(rule.resourceId, military.settings))
        throw Error('Unknown resource in the consumption profile: ' + rule.resourceId + '.');
      patch.resourceProfile = change.resourceProfile ?? undefined;
    }
  }
  if (change.inventories?.length) {
    if (!isEntity(record)) skip.push('inventories apply to positioned entities');
    else patch.inventories = inventoryRows(military, record, change.inventories);
  }
  if (change.aircraftAvailability) {
    if (record.kind !== 'air') skip.push('aircraft availability applies to aviation units');
    else patch.aircraft = record.aircraft.map((row) => {
      const present = row.present ?? row.quantity;
      if (present === undefined) return row;
      const operational = Math.floor(present * change.aircraftAvailability!.operationalPercent / 100 + 1e-9);
      const damaged = row.damaged !== undefined ? Math.min(row.damaged, present - operational) : undefined;
      return { ...row, operational, damaged, unavailable: Math.max(0, present - operational - (damaged ?? 0)) || undefined };
    });
  }
  if (change.status !== undefined) {
    if (!isEntity(record)) skip.push('status applies to positioned entities');
    else patch.status = change.status;
  }
  for (const field of ['parentId', 'operationalId', 'commandId'] as const) {
    if (change[field] === undefined) continue;
    if (!isManaged(record)) { skip.push('organizational assignments apply to units and commands'); continue; }
    if (change[field] === record.id) throw Error(record.name + ' cannot be assigned to itself.');
    patch[field] = change[field] ?? undefined;
  }
  if (!Object.keys(patch).length) return { skipped: [...new Set(skip)].join('; ') || 'no change' };
  return { patch };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Resolve and evaluate a bulk request without changing anything. Throws only when the request itself is invalid. */
export function previewBulk(military: Military, input: BulkRequest, profiles?: Iterable<string>): BulkPreview {
  const request = bulkRequestSchema.parse(input);
  const selected = resolveSelection(military, request.selection);
  if (!selected.size) throw Error('The selection is empty. Choose records, a filter or a branch.');
  const index = organizationIndex(military.records).byId;
  const known = profiles ? new Set(profiles) : undefined;
  const rows: BulkRow[] = [];
  const patches = new Map<string, Record<string, unknown>>();
  for (const [id, via] of selected) {
    const record = index.get(id)!;
    const result = patchFor(military, record, request.change, known);
    const row: BulkRow = { id, name: record.name, kind: record.kind, revision: record.revision, via, fields: {} };
    if ('skipped' in result) row.skipped = result.skipped;
    else {
      for (const [key, after] of Object.entries(result.patch)) {
        const before = (record as Record<string, unknown>)[key];
        if (!same(before, after)) row.fields[key] = { before, after };
      }
      if (Object.keys(row.fields).length) patches.set(id, result.patch);
      else row.skipped = 'already has these values';
    }
    rows.push(row);
  }
  // The whole result is validated, so cycles, broken references and policy violations are found before anything is applied.
  const records = military.records.map((record) => {
    const patch = patches.get(record.id);
    if (!patch) return record;
    const next = militaryRecordSchema.parse({ ...record, ...patch, ...recordMetadata('edit', record) });
    if (isEntity(record) && isEntity(next)) Object.assign(next, { position: record.position });
    return next;
  });
  const next = { ...military, records };
  const warnings = validateMilitary(next);
  const basis = Object.fromEntries(rows.filter((row) => !row.skipped).map((row) => [row.id, row.revision]));
  return { rows, affected: patches.size, skipped: rows.length - patches.size, warnings, basis, next };
}

/**
 * Validate a previewed request against the current records: the result is the next military state and the journal
 * summary. Used by local mode (which journals through its own commit) and by applyBulk.
 */
export function resolveBulk(military: Military, input: BulkRequest, profiles?: Iterable<string>) {
  const preview = previewBulk(military, input, profiles);
  if (!preview.affected) throw Error('No selected record would change.');
  if (input.basis) {
    const stale = Object.entries(preview.basis).filter(([id, revision]) => input.basis![id] !== revision);
    const missing = Object.keys(input.basis).filter((id) => !(id in preview.basis));
    if (stale.length || missing.length) throw new BulkConflict((stale.length + missing.length) +
      ' affected records changed after the preview. Review the bulk edit again before applying it.');
  }
  return { preview, next: preview.next, summary: 'Bulk edit · ' + preview.affected + ' records · ' + describeChange(input.change) };
}

/** Apply a previewed request to a scenario as one journalled transaction. */
export function applyBulk(scenario: Scenario, input: BulkRequest, actor?: string): { scenario: Scenario; preview: BulkPreview } {
  const { preview, summary } = resolveBulk(scenario.military, input, scenario.mobility.profiles.map((item) => item.id));
  const event = describeTransaction(scenario.military, preview.next, { scenarioId: scenario.id, campaignDate: scenario.campaignDate,
    reason: input.reason, summary });
  if (event && actor) event.actor = actor;
  return { preview, scenario: { ...scenario, military: preview.next, journal: event ? [...scenario.journal, event] : scenario.journal } };
}

export function describeChange(change: BulkChange) {
  const parts: string[] = [];
  if (change.templateId !== undefined) parts.push(change.templateId ? 'template' : 'clear template');
  if (change.mobilityProfileId !== undefined) parts.push(change.mobilityProfileId ? 'mobility profile' : 'clear mobility profile');
  if (change.resourceProfile !== undefined) parts.push('consumption profile');
  if (change.inventories?.length) parts.push('inventories');
  if (change.aircraftAvailability) parts.push('aircraft availability ' + change.aircraftAvailability.operationalPercent + '%');
  if (change.status) parts.push('status ' + change.status);
  if (change.parentId !== undefined) parts.push('organizational parent');
  if (change.operationalId !== undefined) parts.push('operational attachment');
  if (change.commandId !== undefined) parts.push('command');
  return parts.join(', ');
}

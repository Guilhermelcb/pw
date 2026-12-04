import { z } from 'zod';
import type { Military, MilitaryRecord } from './schema.js';

export const eventKinds = ['Create', 'Modify', 'Delete', 'Administrative reassignment', 'Operational reassignment',
  'Command reassignment', 'Physical attachment', 'Physical detachment', 'Reposition', 'Rotation',
  'Template modification', 'Inventory adjustment', 'Bulk import', 'Undo', 'Redo', 'Settings', 'Scenario branch',
  'Order created', 'Route modified', 'Transportation mode changed', 'Route validated', 'Order prepared', 'Order cancelled', 'Order deleted', 'Route imported',
  'Route assessed', 'Terrain correction created', 'Terrain correction modified', 'Terrain correction deleted', 'Campaign condition changed', 'Crossing registered', 'Crossing modified',
  'Mobility profile modified', 'Movement rules modified', 'Execution started', 'Execution advanced', 'Execution paused', 'Execution resumed',
  'Execution completed', 'Execution cancelled', 'Execution reconciled', 'Assumption approved', 'Acknowledgement recorded',
  'Region created', 'Region modified', 'Region removed', 'Campaign advanced', 'Departure scheduled', 'Departure modified',
  'Regional transfer', 'Regional transfer pending', 'Synchronization override',
  'Resource consumption', 'Resource exhaustion', 'Resource replenishment',
  // v0.7.0 air operations
  'Air mission planned', 'Air mission modified', 'Air mission validated', 'Air mission scheduled', 'Air mission cancelled',
  'Air mission launched', 'Air mission advanced', 'Air mission completed', 'Air mission interrupted', 'Air mission recalled',
  'Recovery revised', 'Mission outcome resolved', 'Airfield condition changed'] as const;
export const journalEvent = z.object({
  version: z.literal(1), id: z.string().min(1), scenarioId: z.string().min(1), transactionId: z.string().min(1),
  actor: z.string(), recordedAt: z.string().datetime(), campaignDate: z.string().datetime(),
  type: z.enum(eventKinds), codes: z.array(z.enum(eventKinds)), summary: z.string(), reason: z.string().optional(),
  changes: z.array(z.object({ recordId: z.string(), name: z.string(), fields: z.record(z.object({ before: z.unknown().optional(), after: z.unknown().optional() })) })),
});
export type JournalEvent = z.infer<typeof journalEvent>;
export type EventKind = JournalEvent['type'];
const ignored = new Set(['id', 'createdAt', 'updatedAt', 'lastAction', 'revision', 'lastInventoryAdjustment']);

function changesFor(previous?: MilitaryRecord, next?: MilitaryRecord): JournalEvent['changes'][number] {
  const item = next ?? previous!;
  const old = (previous ?? {}) as Record<string, unknown>, current = (next ?? {}) as Record<string, unknown>;
  const keys = previous && next ? new Set([...Object.keys(old), ...Object.keys(current)]) : new Set(Object.keys(next ?? previous ?? {}));
  const fields: JournalEvent['changes'][number]['fields'] = {};
  for (const key of keys) {
    if (ignored.has(key) || Object.is(old[key], current[key]) || JSON.stringify(old[key]) === JSON.stringify(current[key])) continue;
    fields[key] = { before: old[key], after: current[key] };
  }
  return { recordId: item.id, name: item.name, fields };
}

export function describeTransaction(before: Military, after: Military, context: {
  scenarioId: string; campaignDate: string; type?: EventKind; reason?: string; summary?: string;
}): JournalEvent | undefined {
  const codes = new Set<EventKind>();
  const changes: JournalEvent['changes'] = [];
  if (before.records !== after.records) {
    const old = new Map(before.records.map((item) => [item.id, item]));
    for (const item of after.records) {
      const prior = old.get(item.id);
      old.delete(item.id);
      if (prior === item) continue;
      const change = changesFor(prior, item);
      if (!Object.keys(change.fields).length) continue;
      const fields = change.fields;
      if (!prior) codes.add('Create');
      else {
        if ('parentId' in fields) codes.add('Administrative reassignment');
        if ('operationalId' in fields) codes.add('Operational reassignment');
        if ('commandId' in fields) codes.add('Command reassignment');
        if ('inventories' in fields) codes.add('Inventory adjustment');
        if ('heading' in fields || 'headingOffset' in fields) codes.add('Rotation');
        if ('position' in fields && 'position' in prior && 'position' in item) {
          if (item.position.mode === 'independent' && prior.position.mode !== 'independent') codes.add('Physical detachment');
          else if (item.position.mode !== 'independent' && (prior.position.mode !== item.position.mode ||
            ('formationId' in prior.position ? prior.position.formationId : 'hostId' in prior.position ? prior.position.hostId : undefined) !==
            ('formationId' in item.position ? item.position.formationId : item.position.hostId)))
            codes.add('Physical attachment');
          else codes.add('Reposition');
        }
        if ('fields' in item) codes.add('Template modification');
        if (!codes.size) codes.add('Modify');
      }
      changes.push(change);
    }
    for (const deleted of old.values()) { changes.push(changesFor(deleted)); codes.add('Delete'); }
  }
  if (before.capacityPolicy !== after.capacityPolicy || JSON.stringify(before.settings) !== JSON.stringify(after.settings)) {
    codes.add('Settings');
    changes.push({ recordId: '', name: 'Military settings', fields: {
      settings: { before: before.settings, after: after.settings }, capacityPolicy: { before: before.capacityPolicy, after: after.capacityPolicy },
    } });
  }
  if (!changes.length) return undefined;
  const id = crypto.randomUUID(), type = context.type ?? [...codes][0] ?? 'Modify';
  return { id, transactionId: id, version: 1, scenarioId: context.scenarioId, campaignDate: context.campaignDate,
    actor: 'Local administrator', recordedAt: new Date().toISOString(), type, codes: [...codes], changes,
    reason: context.reason?.trim() || undefined,
    summary: context.summary ?? (changes.length === 1 ? type + ' · ' + changes[0].name : type + ' · ' + changes.length + ' records') };
}

export function administrativeEvent(context: { scenarioId: string; campaignDate: string }, type: EventKind, summary: string,
  changes: JournalEvent['changes'], reason?: string, codes: EventKind[] = [type]): JournalEvent {
  const id = crypto.randomUUID();
  return { id, transactionId: id, version: 1, ...context, recordedAt: new Date().toISOString(),
    actor: 'Local administrator', type, codes, summary, changes, reason };
}

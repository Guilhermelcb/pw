import { isEntity, isManaged, militaryRecordSchema, recordMetadata, type Military, type MilitaryRecord } from './schema.js';
import { validateMilitary } from './operations.js';
import { physicalParent, resolvePoses, type Location } from './positions.js';

export type Perspective = 'Administrative' | 'Operational' | 'Command' | 'Physical' | 'Hosted';
export type Assignment = Extract<Perspective, 'Administrative' | 'Operational' | 'Command'>;
export const assignmentFields = { Administrative: 'parentId', Operational: 'operationalId', Command: 'commandId' } as const;

export function parentIn(record: MilitaryRecord, perspective: Perspective) {
  if (perspective === 'Physical') return isEntity(record) && record.position.mode === 'formation-relative' ? record.position.formationId : undefined;
  if (perspective === 'Hosted') return isEntity(record) && record.position.mode === 'hosted' ? record.position.hostId : undefined;
  if (!isManaged(record)) return;
  return record[assignmentFields[perspective]];
}

const cache = new WeakMap<MilitaryRecord[], ReturnType<typeof buildIndex>>();
function buildIndex(records: MilitaryRecord[]) {
  const byId = new Map(records.map((record) => [record.id, record]));
  const views = new Map<Perspective, Map<string, MilitaryRecord[]>>();
  const physical = new Map<string, MilitaryRecord[]>();
  const add = (index: Map<string, MilitaryRecord[]>, id: string | undefined, record: MilitaryRecord) => {
    if (!id) return;
    if (!index.has(id)) index.set(id, []);
    index.get(id)!.push(record);
  };
  for (const record of records) add(physical, physicalParent(record), record);
  const children = (perspective: Perspective) => {
    let result = views.get(perspective);
    if (!result) {
      result = new Map();
      for (const record of records) add(result, parentIn(record, perspective), record);
      views.set(perspective, result);
    }
    return result;
  };
  return { byId, children, physical };
}
export function organizationIndex(records: MilitaryRecord[]) {
  const existing = cache.get(records);
  if (existing) return existing;
  const index = buildIndex(records);
  cache.set(records, index);
  return index;
}

export function descendants(id: string, children: Map<string, MilitaryRecord[]>) {
  const seen = new Set([id]), pending = [id], result: MilitaryRecord[] = [];
  while (pending.length) for (const child of children.get(pending.pop()!) ?? []) {
    if (seen.has(child.id)) continue;
    seen.add(child.id);
    pending.push(child.id);
    result.push(child);
  }
  return result;
}

export function ancestry(id: string, records: MilitaryRecord[], perspective: Perspective) {
  const { byId } = organizationIndex(records);
  const seen = new Set<string>(), result: MilitaryRecord[] = [];
  let record = byId.get(id);
  while (record && !seen.has(record.id)) {
    seen.add(record.id);
    result.unshift(record);
    record = byId.get(parentIn(record, perspective) ?? '');
  }
  return result;
}

export function updateRecords(state: Military, patches: Map<string, Record<string, unknown>>, additions: unknown[] = []) {
  const { byId } = organizationIndex(state.records);
  for (const id of patches.keys()) if (!byId.has(id)) throw Error('A selected record is unavailable.');
  const records = state.records.map((record) => {
    const patch = patches.get(record.id);
    if (!patch) return record;
    if (Object.hasOwn(patch, 'kind') && patch.kind !== record.kind) throw Error('A record cannot change its kind.');
    const next = militaryRecordSchema.parse({ ...record, ...patch, ...recordMetadata('edit', record) });
    if (!Object.hasOwn(patch, 'position') && isEntity(record) && isEntity(next)) Object.assign(next, { position: record.position });
    return next;
  });
  const next = { ...state, records: [...records, ...additions.map((record) => militaryRecordSchema.parse(record))] };
  validateMilitary(next);
  return next;
}

export function assignMany(state: Military, ids: string[], assignment: Assignment, destination?: string) {
  const { byId } = organizationIndex(state.records);
  if (!ids.length || ids.some((id) => !byId.get(id) || !isManaged(byId.get(id)!))) throw Error('Select units or commands to reassign.');
  return updateRecords(state, new Map(ids.map((id) => [id, { [assignmentFields[assignment]]: destination }])));
}

export function createFormation(state: Military, ids: string[], kind: 'ground' | 'naval' | 'command', name: string, at: Location) {
  const { byId } = organizationIndex(state.records);
  if (!ids.length || ids.some((id) => !byId.get(id) || !isManaged(byId.get(id)!))) throw Error('Select units or commands to group.');
  const metadata = recordMetadata('create');
  const factionIds = new Set(ids.map((id) => (byId.get(id) as { factionId?: string }).factionId));
  const record = { ...metadata, name, kind, factionId: factionIds.size === 1 ? [...factionIds][0] : undefined,
    ...(kind === 'command' ? {} : { position: { mode: 'independent', coordinates: at } }) };
  return { id: metadata.id, state: updateRecords(state, new Map(ids.map((id) => [id, { parentId: metadata.id }])), [record]) };
}

export function duplicateFormation(state: Military, id: string, mode: 'record' | 'structure' | 'all') {
  const { byId, children } = organizationIndex(state.records);
  const root = byId.get(id);
  if (!root || !['ground', 'naval', 'command'].includes(root.kind)) throw Error('Select a formation or command.');
  const family = [root, ...(mode === 'record' ? [] : descendants(id, children('Administrative')))];
  const include = family.filter((item) => mode === 'all' || ['ground', 'naval', 'command'].includes(item.kind));
  const ids = new Map(include.map((item) => [item.id, crypto.randomUUID()]));
  const poses = resolvePoses(state.records);
  const remap = (old: string | undefined) => old ? ids.get(old) ?? old : undefined;
  const copies = include.map((item) => {
    const copy: Record<string, unknown> = { ...item, ...recordMetadata('duplicate'), id: ids.get(item.id),
      name: item.name.slice(0, 233) + ' copy', sourceId: undefined };
    if (isManaged(item)) {
      copy.parentId = remap(item.parentId);
      copy.operationalId = remap(item.operationalId);
      copy.commandId = remap(item.commandId);
    }
    if (isEntity(item)) {
      const parent = physicalParent(item), pose = poses.get(item.id);
      if (item.position.mode === 'formation-relative' && parent && ids.has(parent)) copy.position = { ...item.position, formationId: ids.get(parent) };
      else if (item.position.mode === 'hosted' && parent && ids.has(parent)) copy.position = { ...item.position, hostId: ids.get(parent) };
      else if (parent && pose) {
        copy.position = { mode: 'independent', coordinates: pose.coordinates };
        if (item.kind === 'ship' || item.kind === 'naval') { copy.heading = pose.heading; copy.headingOffset = undefined; }
      }
      if (item.kind === 'installation') copy.originFeatureId = undefined;
      if (mode === 'structure') {
        copy.inventories = [];
        copy.lastInventoryAdjustment = undefined;
        copy.readiness = undefined;
        if (item.kind === 'ground') { copy.strength = { basis: 'Direct' }; copy.equipment = []; copy.reportedEquipment = undefined; }
      }
    }
    return copy;
  });
  return { id: ids.get(id)!, state: updateRecords(state, new Map(), copies) };
}

export function movementSubject(records: MilitaryRecord[], id: string) {
  const index = organizationIndex(records);
  const record = index.byId.get(id);
  const positioned = !!record && isEntity(record);
  const followers = descendants(id, index.physical).map((item) => item.id);
  const linked = new Set(followers);
  return {
    independent: positioned && record.position.mode === 'independent' && record.kind !== 'installation',
    detachFirst: positioned && record.position.mode !== 'independent',
    followers,
    characteristics: positioned ? {
      kind: record.kind, classification: record.classification,
      templateId: 'templateId' in record ? record.templateId : undefined,
      mobility: record.kind === 'ground' ? record.mobility : undefined,
      heading: resolvePoses(records).get(record.id)?.heading,
    } : undefined,
    independentSubordinates: descendants(id, index.children('Administrative')).filter((item) => isEntity(item) && !linked.has(item.id)).map((item) => item.id),
  };
}

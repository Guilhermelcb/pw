import { isEntity, isManaged, isTemplate, militaryRecordSchema, militarySchema, recordMetadata,
  type Military, type MilitaryEntity, type MilitaryRecord, type RecordKind } from './schema.js';

export type Location = [number, number];
const positionParent = (item: MilitaryRecord) => !isEntity(item) ? undefined
  : item.position.mode === 'hosted' ? item.position.hostId
    : item.position.mode === 'formation-relative' ? item.position.formationId : undefined;

export function effectiveShip(ship: Extract<MilitaryRecord, { kind: 'ship' }>, template?: MilitaryRecord) {
  return { ...(template?.kind === 'ship-class' ? template.specs : {}), ...ship.overrides };
}

export function aviationCapacity(host: MilitaryRecord, index: Map<string, MilitaryRecord>) {
  if (host.kind === 'ship') {
    const spec = effectiveShip(host, index.get(host.templateId ?? ''));
    return spec.carrierCapable ? (spec.aircraftCapacity ?? Infinity) : undefined;
  }
  if (host.kind !== 'installation') return undefined;
  const compatible = host.capabilities.map((item) => {
    const template = index.get(item.templateId ?? '');
    return { ...(template?.kind === 'capability-template' ? template.capability : {}), ...item };
  }).filter((item) => item.aviation ?? item.category.toLowerCase() === 'airfield');
  return compatible.length ? compatible.reduce((sum, item) => sum + (item.aircraftCapacity ?? Infinity), 0) : undefined;
}

export function physicalCandidates(entity: MilitaryEntity, records: MilitaryRecord[], mode: 'hosted' | 'formation-relative') {
  const index = new Map(records.map((item) => [item.id, item]));
  return records.filter((other) => other.id !== entity.id && (mode === 'hosted'
    ? entity.kind === 'air' && aviationCapacity(other, index) !== undefined
    : (entity.kind === 'ground' && other.kind === 'ground') ||
      ((entity.kind === 'ship' || entity.kind === 'naval') && other.kind === 'naval')));
}

function assertAcyclic(index: Map<string, MilitaryRecord>, edge: (r: MilitaryRecord) => string | undefined, label: string) {
  const done = new Set<string>();
  for (const record of index.values()) {
    if (done.has(record.id)) continue;
    const walking = new Set<string>();
    let item: MilitaryRecord | undefined = record;
    while (item && !done.has(item.id)) {
      if (walking.has(item.id)) throw Error(`${label} cycle involving ${item.name}.`);
      walking.add(item.id);
      const next = edge(item);
      item = next ? index.get(next) : undefined;
    }
    for (const id of walking) done.add(id);
  }
}

const composedKinds: Record<string, RecordKind> = { ground: 'equipment-type', 'ground-template': 'equipment-type', air: 'aircraft-type' };
const parents: RecordKind[] = ['ground', 'naval', 'command'];
export function validateMilitary(state: Military): string[] {
  const index = new Map(state.records.map((r) => [r.id, r]));
  if (index.size !== state.records.length) throw Error('Duplicate military record ID.');
  const check = (owner: MilitaryRecord, id: string | undefined, types: RecordKind[], field: string) => {
    if (!id) return;
    const match = index.get(id);
    if (!match || id === owner.id || !types.includes(match.kind)) throw Error(`${owner.name}: invalid ${field} reference (${id}).`);
    return match;
  };
  const warnings: string[] = [];
  const diplomaticPairs = new Set<string>();
  const hosted = new Map<string, { amount: number; limit: number }>();
  for (const item of state.records) {
    if ('factionId' in item) check(item, item.factionId, ['faction'], 'faction');
    if (isManaged(item)) {
      check(item, item.parentId, parents, 'organizational parent');
      check(item, item.operationalId, parents, 'operational attachment');
      check(item, item.commandId, ['command'], 'command');
    }
    if (item.kind === 'alliance') {
      if (item.memberIds.length !== new Set(item.memberIds).size) throw Error(`${item.name}: duplicate alliance member.`);
      for (const id of item.memberIds) check(item, id, ['faction'], 'alliance member');
    }
    if (item.kind === 'diplomacy') {
      check(item, item.firstFactionId, ['faction'], 'first faction');
      check(item, item.secondFactionId, ['faction'], 'second faction');
      const key = JSON.stringify([item.firstFactionId, item.secondFactionId].sort());
      if (item.firstFactionId === item.secondFactionId || diplomaticPairs.has(key)) throw Error(`${item.name}: select a distinct pair of factions with one relationship.`);
      diplomaticPairs.add(key);
    }
    if (item.kind === 'ship') check(item, item.templateId, ['ship-class'], 'ship class');
    if (item.kind === 'ground') check(item, item.templateId, ['ground-template'], 'ground template');
    if (item.kind === 'installation') {
      check(item, item.controllerId, ['faction'], 'controller');
      for (const capability of item.capabilities) check(item, capability.templateId, ['capability-template'], 'capability template');
    }
    const composition = 'equipment' in item ? item.equipment : 'aircraft' in item ? item.aircraft : [];
    for (const part of composition) check(item, part.templateId, [composedKinds[item.kind]], 'composition template');
    if (isTemplate(item)) {
      if (new Set(item.fields.map((field) => field.key)).size !== item.fields.length) throw Error(`${item.name}: duplicate custom field key.`);
      for (const field of item.fields) {
        const min = field.minimum ?? -Infinity, max = field.maximum ?? Infinity;
        if (min > max) throw Error(`${item.name}: invalid bounds for ${field.label}.`);
        for (const value of [field.default, item.values[field.key]]) {
          if (value === undefined) continue;
          const expected = field.type === 'text' ? 'string' : field.type;
          if (typeof value !== expected || (typeof value === 'number' && (!Number.isFinite(value) || value < min || value > max)))
            throw Error(`${item.name}: ${field.label} must be a valid ${field.type}.`);
        }
      }
    }
    if (!isEntity(item)) continue;
    const keys = new Set<string>();
    for (const row of item.inventories) {
      const key = JSON.stringify([row.resource.toLowerCase(), row.unit.toLowerCase()]);
      if (keys.has(key) || (row.capacity !== undefined && row.quantity > row.capacity)) throw Error(`${item.name}: duplicate inventory row or quantity exceeds capacity.`);
      keys.add(key);
    }
    if (item.kind === 'air' && item.presentAircraft !== undefined &&
        (item.operationalAircraft ?? 0) + (item.damagedAircraft ?? 0) > item.presentAircraft)
      throw Error(`${item.name}: operational and damaged aircraft exceed aircraft present.`);
    if (item.position.mode === 'formation-relative') {
      const kinds: RecordKind[] = item.kind === 'ground' ? ['ground'] : item.kind === 'ship' || item.kind === 'naval' ? ['naval'] : [];
      check(item, item.position.formationId, kinds, 'physical formation');
    } else if (item.position.mode === 'hosted') {
      const host = check(item, item.position.hostId, ['ship', 'installation'], 'host');
      const limit = host && aviationCapacity(host, index);
      if (!host || item.kind !== 'air' || limit === undefined) throw Error(`${item.name}: select a compatible aviation host.`);
      if (host.kind === 'ship' && item.aircraft.some((part) => {
        const type = index.get(part.templateId);
        return type?.kind === 'aircraft-type' && type.specs.carrierCapable === false && part.quantity > 0;
      })) throw Error(item.name + ': a listed aircraft type is incompatible with carriers.');
      const amount = (hosted.get(host.id)?.amount ?? 0) + (item.presentAircraft ?? item.aircraft.reduce((sum, part) => sum + part.quantity, 0));
      hosted.set(host.id, { limit, amount });
    }
  }
  assertAcyclic(index, (item) => 'parentId' in item ? item.parentId : undefined, 'Organizational');
  assertAcyclic(index, (item) => 'operationalId' in item ? item.operationalId : undefined, 'Operational');
  assertAcyclic(index, (item) => 'commandId' in item ? item.commandId : undefined, 'Command');
  assertAcyclic(index, positionParent, 'Physical position');
  for (const [id, { amount, limit }] of hosted) if (amount > limit) {
    const warning = `${index.get(id)!.name}: ${amount} aircraft exceed the host capacity of ${limit}.`;
    if (state.capacityPolicy === 'Enforce') throw Error(warning);
    warnings.push(warning);
  }
  return warnings;
}

export function parseMilitary(input: unknown): Military {
  const parsed = militarySchema.parse(input);
  validateMilitary(parsed);
  return parsed;
}

function addOffset([longitude, latitude]: Location, { east, north }: { east: number; north: number }): Location {
  const radians = Math.PI / 180;
  const distance = Math.hypot(east, north) / 6371008.8;
  const bearing = Math.atan2(east, north), lat = latitude * radians;
  const outputLat = Math.asin(Math.min(1, Math.max(-1, Math.sin(lat) * Math.cos(distance) + Math.cos(lat) * Math.sin(distance) * Math.cos(bearing))));
  const delta = Math.atan2(Math.sin(bearing) * Math.sin(distance) * Math.cos(lat), Math.cos(distance) - Math.sin(lat) * Math.sin(outputLat));
  return [(((longitude + delta / radians + 180) % 360) + 360) % 360 - 180, outputLat / radians];
}

const positionsByRecords = new WeakMap<MilitaryRecord[], Map<string, Location>>();
let lastPositions: { entities: MilitaryEntity[]; locations: Map<string, Location> } | undefined;
export function resolvePositions(records: MilitaryRecord[]) {
  const cached = positionsByRecords.get(records);
  if (cached) return cached;
  const entities = records.filter(isEntity);
  if (lastPositions?.entities.length === entities.length &&
      entities.every((item, index) => item.id === lastPositions!.entities[index].id && item.position === lastPositions!.entities[index].position)) {
    positionsByRecords.set(records, lastPositions.locations);
    return lastPositions.locations;
  }
  const index = new Map(records.map((item) => [item.id, item]));
  const resolved = new Map<string, Location>();
  for (const record of entities) {
    if (resolved.has(record.id)) continue;
    const path: MilitaryEntity[] = [];
    const seen = new Set<string>();
    let current: MilitaryRecord | undefined = record;
    while (current && isEntity(current) && !resolved.has(current.id) && !seen.has(current.id)) {
      if (current.position.mode === 'independent') { resolved.set(current.id, current.position.coordinates); break; }
      path.push(current);
      seen.add(current.id);
      current = index.get(positionParent(current) ?? '');
    }
    let location = current && resolved.get(current.id);
    for (const item of path.reverse()) {
      if (!location) break;
      if (item.position.mode === 'formation-relative' && item.position.offsetMeters) location = addOffset(location, item.position.offsetMeters);
      resolved.set(item.id, location);
    }
  }
  lastPositions = { entities, locations: resolved };
  positionsByRecords.set(records, resolved);
  return resolved;
}

export function installRecord(state: Military, input: unknown): Military {
  const item = militaryRecordSchema.parse(input);
  const old = state.records.find((record) => record.id === item.id);
  if (old && old.kind !== item.kind) throw Error('An existing record cannot change its category.');
  if (old && isEntity(old) && isEntity(item) && JSON.stringify(old.position) === JSON.stringify(item.position))
    Object.assign(item, { position: old.position });
  const records = old ? state.records.map((record) => record.id === item.id ? item : record) : [...state.records, item];
  const next = { ...state, records };
  validateMilitary(next);
  return next;
}

export function reposition(state: Military, id: string, location: Location): Military {
  const item = state.records.find((record) => record.id === id);
  if (!item || !isEntity(item)) throw Error('Select a positioned entity.');
  if (item.position.mode !== 'independent') throw Error('Detach the entity before setting an independent position.');
  return installRecord(state, { ...item, ...recordMetadata('reposition', item), position: { mode: 'independent', coordinates: location } });
}

export function removeMilitaryRecord(state: Military, id: string, replacementId?: string): Military {
  const removed = state.records.find((record) => record.id === id);
  if (!removed) throw Error('The record is unavailable.');
  const positions = resolvePositions(state.records);
  const records = state.records.filter((item) => item.id !== id).flatMap((item) => {
    if (item.kind === 'diplomacy' && (item.firstFactionId === id || item.secondFactionId === id)) return [];
    const patch: Record<string, unknown> = {};
    for (const key of ['factionId', 'controllerId', 'parentId', 'operationalId', 'commandId'] as const) {
      if (key in item && (item as Record<string, unknown>)[key] === id) patch[key] = replacementId;
    }
    if (item.kind === 'alliance' && item.memberIds.includes(id)) patch.memberIds = item.memberIds.filter((member) => member !== id);
    if (isEntity(item) && positionParent(item) === id) {
      const location = positions.get(item.id);
      if (!location) throw Error(`Cannot detach ${item.name} without a resolved position.`);
      patch.position = { mode: 'independent', coordinates: location };
    }
    return [Object.keys(patch).length ? militaryRecordSchema.parse({ ...item, ...patch, ...recordMetadata('detach', item) }) : item];
  });
  const next = { ...state, records };
  try { validateMilitary(next); }
  catch (error) {
    if (isTemplate(removed)) throw Error('This template is still in use. Replace or clear its references before deleting it.');
    throw error;
  }
  return next;
}

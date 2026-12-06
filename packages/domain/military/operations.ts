import { isEntity, isManaged, isTemplate, militaryRecordSchema, militarySchema, recordMetadata,
  type Military, type MilitaryEntity, type MilitaryRecord, type RecordKind } from './schema.js';

import { physicalParent as positionParent, resolvePoses, type Location } from './positions.js';
import { aircraftStrength, effectiveCustomValues, fuelQuantity, inventoryBasis, normalizeFuel, shipFuelResource } from './statistics.js';
export { resolvePositions, type Location } from './positions.js';

export function effectiveShip(ship: Extract<MilitaryRecord, { kind: 'ship' }>, template?: MilitaryRecord) {
  return { ...(template?.kind === 'ship-class' ? template.specs : {}), ...ship.overrides };
}

/**
 * Aviation slots of a ship. Conventional flight-deck aircraft need a carrier-capable class and count against
 * `aircraftCapacity`; seaplanes count against `seaplaneCapacity`. Neither implies the other.
 */
export function shipAviation(ship: Extract<MilitaryRecord, { kind: 'ship' }>, index: Map<string, MilitaryRecord>) {
  const spec = effectiveShip(ship, index.get(ship.templateId ?? ''));
  return { conventional: spec.carrierCapable ? (spec.aircraftCapacity ?? Infinity) : undefined,
    seaplanes: spec.seaplaneCapacity ? spec.seaplaneCapacity : undefined };
}
export function aviationCapacity(host: MilitaryRecord, index: Map<string, MilitaryRecord>) {
  if (host.kind === 'ship') {
    const slots = shipAviation(host, index);
    return slots.conventional === undefined && slots.seaplanes === undefined ? undefined : (slots.conventional ?? 0) + (slots.seaplanes ?? 0);
  }
  if (host.kind !== 'installation') return undefined;
  const compatible = host.capabilities.map((item) => {
    const template = index.get(item.templateId ?? '');
    return { ...(template?.kind === 'capability-template' ? template.capability : {}), ...item };
  }).filter((item) => item.aviation ?? item.category.toLowerCase() === 'airfield');
  return compatible.length ? compatible.reduce((sum, item) => sum + (item.aircraftCapacity ?? Infinity), 0) : undefined;
}

/** Ships in a naval formation's physical tree, or the ship itself. */
export function shipsOf(host: MilitaryRecord, records: MilitaryRecord[]) {
  if (host.kind === 'ship') return [host];
  if (host.kind !== 'naval') return [];
  const children = new Map<string, MilitaryRecord[]>();
  for (const item of records) if (isEntity(item) && item.position.mode === 'formation-relative')
    children.set(item.position.formationId, [...(children.get(item.position.formationId) ?? []), item]);
  const out: Extract<MilitaryRecord, { kind: 'ship' }>[] = [], queue = [host.id], seen = new Set<string>();
  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const child of children.get(id) ?? []) { if (child.kind === 'ship') out.push(child); if (child.kind === 'naval') queue.push(child.id); }
  }
  return out;
}
/** Whether an air unit on this host is operated (aviation hosting) rather than carried as cargo. */
export const operatesAircraft = (host: MilitaryRecord, index: Map<string, MilitaryRecord>) => host.kind === 'installation' || aviationCapacity(host, index) !== undefined;

export function physicalCandidates(entity: MilitaryEntity, records: MilitaryRecord[], mode: 'hosted' | 'formation-relative') {
  const index = new Map(records.map((item) => [item.id, item]));
  return records.filter((other) => other.id !== entity.id && (mode === 'hosted'
    ? (entity.kind === 'air' && (aviationCapacity(other, index) !== undefined || other.kind === 'naval' || other.kind === 'ship')) ||
      (entity.kind === 'ground' && (other.kind === 'naval' || other.kind === 'ship'))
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
/** Organizational parents. Air units may contain air units (air group, wing, squadron, flight). */
const parents: RecordKind[] = ['ground', 'naval', 'command', 'air'];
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
  const hosted = new Map<string, { amount: number; limit: number; label: string }>();
  const embarked = new Map<string, { troops: number; unknown: string[] }>();
  const resources = state.settings?.resources ?? [];
  const layouts = state.settings?.layouts ?? [];
  if (new Set(layouts.map((layout) => layout.id)).size !== layouts.length)
    throw Error('Layout presets must have unique IDs.');
  if (new Set(resources.map((resource) => resource.id)).size !== resources.length ||
      resources.some((resource) => resource.id === shipFuelResource)) throw Error('Resource definitions must have unique IDs. Ship fuel has a built-in definition.');
  for (const item of state.records) {
    if ('factionId' in item) check(item, item.factionId, ['faction'], 'faction');
    if (isManaged(item)) {
      const administrative = check(item, item.parentId, parents, 'organizational parent');
      const operational = check(item, item.operationalId, parents, 'operational attachment');
      check(item, item.commandId, ['command'], 'command');
      if (state.settings?.organization !== 'Allow') {
        for (const [name, parent] of [['Administrative', administrative], ['Operational', operational]] as const) {
          if (!parent) continue;
          const usual = state.settings?.compatibility?.[name + ':' + parent.kind] ??
            (parent.kind === 'naval' ? ['naval', 'ship'] : parent.kind === 'ground' ? ['ground'] : parent.kind === 'air' ? ['air'] : undefined);
          if (!usual || usual.includes(item.kind)) continue;
          const warning = item.name + ': ' + name.toLowerCase() + ' assignment under ' + parent.name + ' is outside the organization policy.';
          if (state.settings?.organization === 'Enforce') throw Error(warning);
          warnings.push(warning);
        }
      }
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
    if (item.kind === 'ground') for (const part of item.reportedEquipment ?? [])
      check(item, part.templateId, ['equipment-type'], 'reported equipment template');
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
    const template = 'templateId' in item ? index.get(item.templateId ?? '') : undefined;
    if (template && isTemplate(template) && item.customValues) {
      const values = effectiveCustomValues(item, template);
      for (const field of template.fields) {
        const value = values[field.key];
        if (value === undefined) continue;
        const expected = field.type === 'text' ? 'string' : field.type;
        if (typeof value !== expected || (typeof value === 'number' && (!Number.isFinite(value) ||
            value < (field.minimum ?? -Infinity) || value > (field.maximum ?? Infinity))))
          throw Error(item.name + ': invalid override for ' + field.label + '.');
      }
    }
    const keys = new Set<string>();
    for (const row of item.inventories) {
      const basis = inventoryBasis(row, resources);
      if (row.resourceId && !basis) throw Error(item.name + ': incompatible resource unit or unknown resource ID.');
      const key = row.resourceId ?? JSON.stringify([row.resource.toLowerCase(), row.unit.toLowerCase()]);
      if (keys.has(key) || (row.capacity !== undefined && row.quantity !== undefined && row.quantity > row.capacity && !row.capacityException)) throw Error(`${item.name}: duplicate inventory row or quantity exceeds capacity.`);
      keys.add(key);
    }
    if (item.kind === 'ship') {
      const template = effectiveShip(item, index.get(item.templateId ?? ''));
      const fuel = item.inventories.find((row) => row.resourceId === shipFuelResource);
      if (item.fuelReview) warnings.push(item.name + ': former ship fuel and inventory require review. The designated inventory row is authoritative.');
      // Design capacities are checked only when known, and only as warnings. Oilers may carry transferable fuel cargo in
      // the unified ship fuel inventory on top of their propulsion bunkers.
      const fuelLimit = template.fuelCapacityTonnes === undefined ? undefined : template.fuelCapacityTonnes + (template.tankerCapacityTonnes ?? 0);
      if (fuel && !fuel.capacityException && fuelLimit !== undefined && fuelQuantity(fuel)! > fuelLimit)
        warnings.push(item.name + ': fuel exceeds the class ' + (template.tankerCapacityTonnes ? 'propulsion and tanker capacity' : 'capacity') + '.');
      const stowed = (resourceId: string) => { const row = item.inventories.find((entry) => entry.resourceId === resourceId);
        return row && !row.capacityException ? inventoryBasis(row, resources)?.quantity : undefined; };
      const aviationFuel = stowed('aviation-fuel'), supplies = stowed('general-supplies');
      if (aviationFuel !== undefined && template.aviationFuelCapacityLitres !== undefined && aviationFuel > template.aviationFuelCapacityLitres)
        warnings.push(item.name + ': aviation fuel exceeds the class aviation fuel capacity.');
      if (supplies !== undefined && template.cargoTonnes !== undefined && supplies > template.cargoTonnes)
        warnings.push(item.name + ': general supplies exceed the class cargo capacity.');
      if (item.crewPresent !== undefined && template.crew !== undefined && item.crewPresent > template.crew)
        warnings.push(item.name + ': crew present exceeds the class complement.');
      if (template.cruisingKnots !== undefined && template.maximumKnots !== undefined && template.cruisingKnots > template.maximumKnots)
        warnings.push(item.name + ': cruising speed exceeds the class maximum.');
    }
    let present: number | undefined;
    if (item.kind === 'air') {
      const totals = aircraftStrength(item);
      present = totals.present.value;
      for (const row of item.aircraft) {
        if (row.present !== undefined && (row.operational ?? 0) + (row.damaged ?? 0) + (row.unavailable ?? 0) > row.present)
          throw Error(item.name + ': aircraft composition states exceed the present count.');
        if (row.present !== undefined && row.quantity !== undefined && row.present !== row.quantity)
          warnings.push(item.name + ': a previously imported quantity differs from the detailed aircraft present count.');
      }
      if (present !== undefined && (totals.operational.value ?? 0) + (totals.damaged.value ?? 0) > present)
        throw Error(item.name + ': operational and damaged aircraft exceed aircraft present.');
      for (const [key, total] of Object.entries(totals)) if (total.conflict)
        warnings.push(item.name + ': reported and complete composition totals differ for ' + key + ' aircraft.');
    }
    if ('heading' in item && item.heading !== undefined && 'headingOffset' in item && item.headingOffset !== undefined)
      throw Error(item.name + ': choose either absolute heading or heading offset.');
    if (item.position.mode === 'formation-relative') {
      const kinds: RecordKind[] = item.kind === 'ground' ? ['ground'] : item.kind === 'ship' || item.kind === 'naval' ? ['naval'] : [];
      check(item, item.position.formationId, kinds, 'physical formation');
      const offset = item.position.offsetMeters;
      if (item.position.frame === 'formation-local' && (item.kind === 'ground' || offset?.east !== undefined || offset?.north !== undefined))
        throw Error(item.name + ': formation-local offsets use forward and starboard for naval entities.');
      if (item.position.frame !== 'formation-local' && (offset?.forward !== undefined || offset?.starboard !== undefined))
        throw Error(item.name + ': geographic offsets use east and north.');
    } else if (item.position.mode === 'hosted') {
      const host = check(item, item.position.hostId, ['ship', 'installation', 'naval'], 'host');
      if (!host) throw Error(`${item.name}: select a compatible host.`);
      if (item.kind === 'ground') {
        // Embarked troops: counted against the troop capacity of the ship or of every ship in the naval formation.
        if (host.kind === 'installation') throw Error(item.name + ': ground units embark on ships or naval formations.');
        const troops = item.strength.present ?? item.strength.reportedPresent;
        const entry = embarked.get(host.id) ?? { troops: 0, unknown: [] };
        if (troops === undefined) entry.unknown.push(item.name); else entry.troops += troops;
        embarked.set(host.id, entry);
        continue;
      }
      if (item.kind !== 'air') throw Error(`${item.name}: only air and ground units can be hosted or embarked.`);
      if (!operatesAircraft(host, index)) continue; // Carried as cargo by a transport ship or convoy; not operated.
      const limit = aviationCapacity(host, index);
      if (limit === undefined) throw Error(`${item.name}: select a compatible aviation host.`);
      const count = (part: { present?: number; quantity?: number }) => part.present ?? part.quantity ?? 0;
      if (present === undefined) warnings.push(item.name + ': present aircraft are unknown for host capacity.');
      if (host.kind === 'ship') {
        const slots = shipAviation(host, index);
        let seaplanes = 0, conventional = 0;
        for (const part of item.aircraft) {
          const type = index.get(part.templateId);
          if (type?.kind !== 'aircraft-type' || !(part.present ?? part.quantity ?? 1)) continue;
          if (type.specs.seaplane) {
            if (slots.seaplanes === undefined) throw Error(item.name + ': ' + host.name + ' cannot operate seaplanes.');
            seaplanes += count(part);
          } else {
            if (slots.conventional === undefined) throw Error(item.name + ': ' + host.name + ' operates seaplanes only; ' + type.name + ' is not a seaplane.');
            if (type.specs.carrierCapable === false) throw Error(item.name + ': a listed aircraft type is incompatible with carriers.');
            conventional += count(part);
          }
        }
        for (const [key, amount, slot, label] of [['conventional', conventional, slots.conventional, 'aircraft'], ['seaplanes', seaplanes, slots.seaplanes, 'seaplanes']] as const) {
          if (slot === undefined || !amount) continue;
          const previous = hosted.get(host.id + '|' + key);
          hosted.set(host.id + '|' + key, { limit: slot, amount: (previous?.amount ?? 0) + amount, label });
        }
        continue;
      }
      const amount = (hosted.get(host.id)?.amount ?? 0) + (present ?? aircraftStrength(item).present.detailed ?? 0);
      hosted.set(host.id, { limit, amount, label: 'aircraft' });
    }
  }
  assertAcyclic(index, (item) => 'parentId' in item ? item.parentId : undefined, 'Organizational');
  assertAcyclic(index, (item) => 'operationalId' in item ? item.operationalId : undefined, 'Operational');
  assertAcyclic(index, (item) => 'commandId' in item ? item.commandId : undefined, 'Command');
  assertAcyclic(index, positionParent, 'Physical position');
  for (const [key, { amount, limit, label }] of hosted) if (amount > limit) {
    const warning = `${index.get(key.split('|')[0])!.name}: ${amount} ${label} exceed the host capacity of ${limit}.`;
    if (state.capacityPolicy === 'Enforce') throw Error(warning);
    warnings.push(warning);
  }
  for (const [id, { troops, unknown }] of embarked) {
    const host = index.get(id)!, ships = shipsOf(host, state.records);
    const capacities = ships.map((ship) => effectiveShip(ship, index.get(ship.templateId ?? '')).troopCapacity);
    if (unknown.length) warnings.push(host.name + ': embarked strength is unknown for ' + unknown.join(', ') + '.');
    if (!ships.length || capacities.some((value) => value === undefined)) {
      warnings.push(host.name + ': troop capacity is unknown' + (ships.length ? ' for some ships' : '') + '; embarkation is unverified.');
      continue;
    }
    const limit = capacities.reduce((sum, value) => sum! + value!, 0)!;
    if (troops > limit) {
      const warning = `${host.name}: ${troops} embarked troops exceed the troop capacity of ${limit}.`;
      if (state.capacityPolicy === 'Enforce') throw Error(warning);
      warnings.push(warning);
    }
  }
  return warnings;
}

export function parseMilitary(input: unknown): Military {
  const parsed = militarySchema.parse(input);
  parsed.records = parsed.records.map(normalizeFuel);
  validateMilitary(parsed);
  return parsed;
}

export function installRecord(state: Military, input: unknown): Military {
  const item = normalizeFuel(militaryRecordSchema.parse(input));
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
  const positions = resolvePoses(state.records);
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
      patch.position = { mode: 'independent', coordinates: location.coordinates };
      if (item.kind === 'ship' || item.kind === 'naval') { patch.heading = location.heading; patch.headingOffset = undefined; }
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

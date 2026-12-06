import { updateRecords, organizationIndex } from './organization.js';
import { aviationCapacity, effectiveShip, operatesAircraft, shipsOf } from './operations.js';
import { resolvePoses, type Location } from './positions.js';
import { isEntity, recordMetadata, type Military, type MilitaryRecord } from './schema.js';

/**
 * Naval transport. Ground and air units embark on a ship or a naval formation (position `hosted`), follow it while it
 * moves, and disembark at its position. A convoy is a naval formation created for the purpose: units embark on it, it
 * moves with ordinary movement orders, and it is removed when the last unit disembarks unless ships joined it.
 *
 * Capacities are checked by military validation: embarked personnel against the ships' troop capacity. Air units on a
 * transport are carried, not operated. No capacity, speed or loading time is assumed.
 */
export type ConvoyTag = { convoy: true; createdAt: string; origin: Location };
export const convoyOf = (record: MilitaryRecord) => record.additional.convoy as ConvoyTag | undefined;

const transportable = (record: MilitaryRecord | undefined) => record?.kind === 'ground' || record?.kind === 'air';
const carrierKinds = new Set(['ship', 'naval']);

/** Embark ground or air units on a ship or naval formation. Air units on an aviation host are hosted for operations. */
export function embarkUnits(state: Military, unitIds: string[], hostId: string) {
  const { byId } = organizationIndex(state.records);
  const host = byId.get(hostId);
  if (!host || !carrierKinds.has(host.kind)) throw Error('Choose a ship or naval formation to embark on.');
  if (!unitIds.length || unitIds.some((id) => !transportable(byId.get(id)))) throw Error('Select ground or air units to embark.');
  return updateRecords(state, new Map(unitIds.map((id) => [id, { position: { mode: 'hosted', hostId } }])));
}

/** Disembark units at the carrier's current position, or at a given landing point. */
export function disembarkUnits(state: Military, unitIds: string[], at?: Location) {
  const { byId } = organizationIndex(state.records);
  const poses = resolvePoses(state.records);
  const patches = new Map<string, Record<string, unknown>>();
  const carriers = new Set<string>();
  for (const id of unitIds) {
    const unit = byId.get(id);
    if (!unit || !isEntity(unit) || unit.position.mode !== 'hosted' || !carrierKinds.has(byId.get(unit.position.hostId)?.kind ?? ''))
      throw Error('Select units embarked on a ship or naval formation.');
    carriers.add(unit.position.hostId);
    patches.set(id, { position: { mode: 'independent', coordinates: at ?? poses.get(id)!.coordinates } });
  }
  let next = updateRecords(state, patches);
  // An emptied convoy without ships of its own is removed.
  for (const id of carriers) {
    const carrier = next.records.find((item) => item.id === id);
    if (!carrier || !convoyOf(carrier)) continue;
    const occupied = next.records.some((item) => isEntity(item) && ((item.position.mode === 'hosted' && item.position.hostId === id) ||
      (item.position.mode === 'formation-relative' && item.position.formationId === id)));
    if (!occupied) next = { ...next, records: next.records.filter((item) => item.id !== id) };
  }
  return next;
}

/**
 * Create a convoy at the units' position (or a chosen port) and embark the units on it. `cruisingKnots` is the convoy
 * speed the administrator sets as a gameplay value; without it, movement planning reports the speed as unknown.
 */
export function createConvoy(state: Military, unitIds: string[], options: { name: string; at?: Location; cruisingKnots?: number; factionId?: string }) {
  const { byId } = organizationIndex(state.records);
  const units = unitIds.map((id) => byId.get(id));
  if (!units.length || units.some((unit) => !transportable(unit))) throw Error('Select ground or air units for the convoy.');
  const factions = new Set(units.map((unit) => (unit as { factionId?: string }).factionId));
  if (factions.size > 1) throw Error('A convoy carries units of one faction.');
  const poses = resolvePoses(state.records);
  const at = options.at ?? poses.get(unitIds[0])?.coordinates;
  if (!at) throw Error('The convoy position cannot be resolved.');
  const metadata = recordMetadata('create');
  const id = 'convoy-' + metadata.revision;
  const convoy = { ...metadata, id, kind: 'naval', name: options.name.trim() || 'Convoy', factionId: options.factionId ?? [...factions][0],
    classification: 'Convoy', position: { mode: 'independent', coordinates: at }, heading: 0,
    aggregateCruisingKnots: options.cruisingKnots, aggregateMaximumKnots: options.cruisingKnots, additional: { convoy: { convoy: true, createdAt: metadata.updatedAt, origin: at } satisfies ConvoyTag } };
  const withConvoy = updateRecords(state, new Map(), [convoy]);
  return { military: embarkUnits(withConvoy, unitIds, id), convoyId: id };
}

/** What a ship or naval formation can carry and what it carries now, for display. Unknown capacities stay unknown. */
export function transportSummary(state: Military, hostId: string) {
  const index = new Map(state.records.map((item) => [item.id, item]));
  const host = index.get(hostId);
  if (!host || !carrierKinds.has(host.kind)) return undefined;
  const ships = shipsOf(host, state.records);
  const specs = ships.map((ship) => effectiveShip(ship, index.get(ship.templateId ?? '')));
  const sum = (values: (number | undefined)[]) => values.length && values.every((value) => value !== undefined) ? values.reduce((a, b) => a! + b!, 0) : undefined;
  const embarked = state.records.filter((item) => isEntity(item) && item.position.mode === 'hosted' && item.position.hostId === hostId && transportable(item));
  const troops = embarked.filter((item) => item.kind === 'ground').map((item) => item.kind === 'ground' ? item.strength.present ?? item.strength.reportedPresent : undefined);
  return {
    ships: ships.length, convoy: !!convoyOf(host),
    troopCapacity: sum(specs.map((spec) => spec.troopCapacity)), cargoTonnes: sum(specs.map((spec) => spec.cargoTonnes)),
    cargoVolumeM3: sum(specs.map((spec) => spec.cargoVolumeM3)),
    embarked: embarked.map((item) => ({ id: item.id, name: item.name, kind: item.kind,
      carried: item.kind === 'air' && !operatesAircraft(host, index) })),
    troops: troops.every((value) => value !== undefined) ? troops.reduce((a, b) => a! + b!, 0) : undefined,
    aviation: aviationCapacity(host, index),
  };
}

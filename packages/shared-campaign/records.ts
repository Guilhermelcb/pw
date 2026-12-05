import type { Scenario } from '../domain/model.js';
import { collectionNames, type CollectionName, type SharedChange, type SharedRow } from './protocol.js';
import { fingerprint } from '../domain/hash.js';
import { emptyPlay, playCollections, playKeys, type PlayCollection, type PlayState } from './play.js';

const nestedParents = new Set(collectionNames.filter((name) => name.includes('.')).map((name) => name.split('.')[0]));

type Metadata = Record<string, unknown>;

function collectionSlot(scenario: Metadata, collection: CollectionName) {
  const [first, second] = collection.split('.');
  if (second === undefined) return { parent: scenario, key: first };
  return { parent: scenario[first] as Metadata, key: second };
}

function emptyCollections(metadata: Metadata): Metadata {
  const scenario = { ...metadata };
  for (const parent of nestedParents) scenario[parent] = { ...scenario[parent] as Metadata };
  return scenario;
}

function collectionRows(collection: CollectionName, values: { id?: string; subjectId?: string }[]): SharedRow[] {
  const occurrences = new Map<string, number>();
  return values.map((value, ordinal) => {
    const logicalId = collection === 'campaign.subjects' || collection === 'campaign.transfers'
      ? value.subjectId! : value.id!;
    const occurrence = occurrences.get(logicalId) ?? 0;
    occurrences.set(logicalId, occurrence + 1);
    // Some portable collections allow repeated IDs. Preserve every row in those imports.
    return { collection, id: JSON.stringify([logicalId, occurrence]), ordinal, value };
  });
}

function rowsByCollection(rows: SharedRow[]): Map<SharedRow['collection'], SharedRow[]> {
  const groups = new Map<SharedRow['collection'], SharedRow[]>();
  for (const row of rows) {
    const group = groups.get(row.collection) ?? [];
    group.push(row);
    groups.set(row.collection, group);
  }
  return groups;
}

function orderedValues(rows: SharedRow[]): unknown[] {
  return rows.sort((a, b) => a.ordinal - b.ordinal).map((row) => row.value);
}

export function splitScenario(scenario: Scenario): { metadata: Metadata; rows: SharedRow[] } {
  const metadata = emptyCollections(scenario);
  const rows: SharedRow[] = [];
  for (const collection of collectionNames) {
    const { parent, key } = collectionSlot(metadata, collection);
    const values = parent[key] as { id?: string; subjectId?: string }[];
    for (const row of collectionRows(collection, values)) rows.push(row);
    delete parent[key];
  }
  return { metadata, rows };
}

export function joinScenario(metadata: Metadata, rows: SharedRow[]): Scenario {
  const scenario = emptyCollections(metadata);
  const groups = rowsByCollection(rows);
  for (const collection of collectionNames) {
    const { parent, key } = collectionSlot(scenario, collection);
    parent[key] = orderedValues(groups.get(collection) ?? []);
  }
  return scenario as Scenario;
}

/** Keep untouched collection arrays and records referentially stable for client selectors. */
export function applySharedChange(current: Scenario, change: SharedChange): Scenario {
  const scenario = emptyCollections(change.metadata ?? current);
  const groups = rowsByCollection(change.rows);
  for (const collection of collectionNames) {
    const { parent, key } = collectionSlot(scenario, collection);
    const previous = collectionSlot(current, collection);
    const operations = groups.get(collection);
    if (!operations?.length) {
      parent[key] = previous.parent[previous.key];
      continue;
    }
    const rows = new Map(collectionRows(collection, previous.parent[previous.key] as { id?: string; subjectId?: string }[])
      .map((row) => [row.id, row]));
    for (const row of operations) {
      if (row.value === null) rows.delete(row.id);
      else rows.set(row.id, row);
    }
    parent[key] = orderedValues([...rows.values()]);
  }
  return scenario as Scenario;
}

const playCollectionSet = new Set<string>(playCollections);
export const isPlayCollection = (collection: string): collection is PlayCollection => playCollectionSet.has(collection);

/** Rows of the non-portable player participation collections. */
export function playRows(play: PlayState): SharedRow[] {
  return playCollections.flatMap((collection) => (play[playKeys[collection]] as { id: string }[])
    .map((value, ordinal) => ({ collection, id: value.id, ordinal, value })));
}

export function joinPlay(rows: SharedRow[]): PlayState {
  const play = emptyPlay() as unknown as Record<keyof PlayState, unknown[]>;
  const groups = rowsByCollection(rows);
  for (const collection of playCollections) play[playKeys[collection]] = orderedValues(groups.get(collection as never) ?? []);
  return play as unknown as PlayState;
}

/** Split a campaign into scenario metadata, scenario rows and player participation rows. */
export function splitCampaign(scenario: Scenario, play: PlayState) {
  const { metadata, rows } = splitScenario(scenario);
  return { metadata, rows: [...rows, ...playRows(play)] };
}

export function joinCampaign(metadata: Metadata, rows: SharedRow[]) {
  return { scenario: joinScenario(metadata, rows.filter((row) => !isPlayCollection(row.collection))),
    play: joinPlay(rows.filter((row) => isPlayCollection(row.collection))) };
}

/** Apply a change to player participation collections, keeping untouched arrays stable. */
export function applyPlayChange(current: PlayState, change: SharedChange): PlayState {
  const groups = rowsByCollection(change.rows.filter((row) => isPlayCollection(row.collection)));
  if (!groups.size) return current;
  const next = { ...current } as unknown as Record<keyof PlayState, unknown[]>;
  for (const [collection, operations] of groups) {
    const key = playKeys[collection as PlayCollection];
    const rows = new Map((current[key] as { id: string }[]).map((value, ordinal) => [value.id, { collection, id: value.id, ordinal, value } as SharedRow]));
    for (const row of operations) {
      if (row.value === null) rows.delete(row.id);
      else rows.set(row.id, row);
    }
    next[key] = orderedValues([...rows.values()]);
  }
  return next as unknown as PlayState;
}

/** Rows that differ between two row sets, with deletions as null values. */
const valueHashes = new WeakMap<object, string>();
/** Row values are never mutated once built, so a value's hash is cached by identity across viewers and revisions. */
function valueHash(value: unknown) {
  if (value === null || typeof value !== 'object') return fingerprint(value);
  let hash = valueHashes.get(value);
  if (hash === undefined) valueHashes.set(value, hash = fingerprint(value));
  return hash;
}

export function diffRows(before: Map<string, string>, after: SharedRow[]): { rows: SharedRow[]; hashes: Map<string, string> } {
  const hashes = new Map<string, string>();
  const rows: SharedRow[] = [];
  for (const row of after) {
    const key = JSON.stringify([row.collection, row.id]);
    const value = row.ordinal + ':' + valueHash(row.value);
    hashes.set(key, value);
    if (before.get(key) !== value) rows.push(row);
  }
  for (const key of before.keys()) {
    if (hashes.has(key)) continue;
    const [collection, id] = JSON.parse(key) as [SharedRow['collection'], string];
    rows.push({ collection, id, ordinal: 0, value: null });
  }
  return { rows, hashes };
}

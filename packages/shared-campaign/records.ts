import type { Scenario } from '../domain/model.js';
import { collectionNames, type CollectionName, type SharedChange, type SharedRow } from './protocol.js';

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

function rowsByCollection(rows: SharedRow[]): Map<CollectionName, SharedRow[]> {
  const groups = new Map<CollectionName, SharedRow[]>();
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

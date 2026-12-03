import type { Scenario } from '../model.js';
import { administrativeEvent, type JournalEvent } from '../military/journal.js';
import { correctionKey, overrideLayers } from './overrides.js';

/** Journal events for created, modified or deleted terrain correction features between two scenario states. */
export function correctionEvents(before: Scenario, after: Scenario, type?: 'Undo' | 'Redo'): JournalEvent[] {
  if (before.features === after.features && before.layers === after.layers) return [];
  const kinds = (s: Scenario) => new Map(s.layers.map((layer) => [layer.id, layer.kind]));
  const pick = (s: Scenario) => {
    const layerKinds = kinds(s);
    return new Map(s.features.filter((feature) => (layerKinds.get(feature.layerId) ?? '') in overrideLayers).map((feature) => [feature.id, feature]));
  };
  const old = pick(before), next = pick(after);
  const events: JournalEvent[] = [];
  for (const id of new Set([...old.keys(), ...next.keys()])) {
    const a = old.get(id), b = next.get(id);
    if (a === b || JSON.stringify(a) === JSON.stringify(b)) continue;
    const kind = type ?? (!a ? 'Terrain correction created' : !b ? 'Terrain correction deleted' : 'Terrain correction modified');
    const feature = (b ?? a)!;
    const fields: JournalEvent['changes'][number]['fields'] = {};
    if (JSON.stringify(a?.geometry) !== JSON.stringify(b?.geometry)) fields.geometry = { before: a?.geometry, after: b?.geometry };
    if (JSON.stringify(a?.properties[correctionKey]) !== JSON.stringify(b?.properties[correctionKey]))
      fields[correctionKey] = { before: a?.properties[correctionKey], after: b?.properties[correctionKey] };
    if (a?.name !== b?.name) fields.name = { before: a?.name, after: b?.name };
    events.push(administrativeEvent({ scenarioId: after.id, campaignDate: after.campaignDate }, kind, kind + ' · ' + feature.name,
      [{ recordId: id, name: feature.name, fields }]));
  }
  return events;
}

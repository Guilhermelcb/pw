import { physicalParent } from '../military/positions.js';
import { isEntity, type Military, type MilitaryEntity, type MilitaryRecord } from '../military/schema.js';
import { effectiveRules, entityIndex } from './catalog.js';
import { ResourceTracker, applyConsumption, mergeSummaries, type ResourceSummary } from './consumption.js';

/**
 * Simulated campaign time of one physical root that was not spent moving or in transitions. `Waiting` is time with an
 * open but stopped execution (blocked, paused or exhausted); `Stationary` is time without movement. Synchronization
 * delays at regional boundaries are never part of a window because that time has not been simulated yet.
 */
export type StationaryWindow = { rootId: string; startAt: string; endAt: string; seconds: number; activity: 'Waiting' | 'Stationary' };

const ms = (value: string) => Date.parse(value);
const timeBased = new Set(['Stationary', 'Waiting']);

/** The physical root of an entity and whether it is carried as a hosted passenger on the way to that root. */
function rootOf(entity: MilitaryEntity, index: Map<string, MilitaryRecord>) {
  let current: MilitaryRecord = entity, hosted = false, guard = 0;
  while (guard++ < 256) {
    if (isEntity(current) && current.position.mode === 'hosted') hosted = true;
    const parent = physicalParent(current);
    const next = parent ? index.get(parent) : undefined;
    if (!next) break;
    current = next;
  }
  return { rootId: current.id, hosted };
}

/** Entities with stationary or waiting consumption rules, grouped by physical root. */
export function stationaryConsumers(records: MilitaryRecord[]) {
  const index = entityIndex(records);
  return records.filter(isEntity).filter((entity) => effectiveRules(entity, index).some((rule) => timeBased.has(rule.activity)))
    .map((entity) => ({ entity, ...rootOf(entity, index) }));
}

/**
 * Charge stationary and waiting consumption for the given windows. Stationary use is not limited by reserves: an
 * inventory that runs out records a shortage with the campaign time at which it reached zero. Hosted passengers are
 * stationary for their whole window even while their host moves.
 */
export function stationaryConsumption(records: MilitaryRecord[], settings: Military['settings'], windows: Map<string, StationaryWindow>) {
  const summaries = new Map<string, ResourceSummary>();
  for (const { entity, rootId, hosted } of stationaryConsumers(records)) {
    const window = windows.get(rootId);
    if (!window) continue;
    const seconds = hosted ? (ms(window.endAt) - ms(window.startAt)) / 1000 : window.seconds;
    if (!(seconds > 0)) continue;
    const activity = hosted ? 'Stationary' : window.activity;
    const tracker = new ResourceTracker(records, settings, [entity]);
    const rates = tracker.rates({ activity });
    const budget = tracker.maxSeconds(rates, false);
    tracker.charge(rates, activity, Math.min(seconds, budget.seconds), 0, false);
    if (budget.limiting && budget.seconds < seconds) {
      const at = new Date(ms(window.endAt) - (seconds - budget.seconds) * 1000).toISOString();
      const entry = tracker.ledger.get(budget.limiting.entityId + '\u0000' + budget.limiting.resourceId)!;
      tracker.shortages.push({ entityId: entry.entityId, name: entry.name, resourceId: entry.resourceId, resource: entry.resource, at,
        message: 'Shortage: ' + entry.name + ' · ' + entry.resource + ' ran out at ' + at.slice(0, 16).replace('T', ' ') + '.' });
    }
    summaries.set(rootId, mergeSummaries([summaries.get(rootId) ?? { entries: [], shortages: [], unknown: [], untracked: [] }, tracker.summary()]));
  }
  const all = mergeSummaries([...summaries.values()]);
  return { byRoot: summaries, summary: all, records: applyConsumption(records, all, settings) };
}

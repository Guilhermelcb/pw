import { effectiveShip } from '../military/operations.js';
import { shipFuelResource } from '../military/statistics.js';
import { recordMetadata, type Military, type MilitaryEntity, type MilitaryRecord } from '../military/schema.js';
import { KNOT_METRES_PER_HOUR } from '../mobility/schema.js';
import { asEntity, effectiveRules, entityIndex, resourceDefinition, resourceState, withQuantity, type ResourceState } from './catalog.js';

export type ResourceActivity = 'Moving' | 'Loading' | 'Unloading' | 'Waiting' | 'Stationary' | (string & {});
/** The situation in which consumption is evaluated. Air operations may add their own activities (for example Flight). */
export type ConsumptionContext = { activity: ResourceActivity; modeId?: string; railway?: boolean; metersPerHour?: number; terrain?: string };
/** A consumption rate of one entity for one resource, in the base unit per second and per metre travelled. */
export type Rate = { entityId: string; resourceId: string; perSecond: number; perMetre: number; source: string; unknown?: string };

const fallback = new Set(['Loading', 'Unloading', 'Waiting']);
const fmt = (value: number, digits = 1) => value.toFixed(digits);

/**
 * Interpolate a ship class fuel profile (t/h by speed). Speeds outside the configured range are not extrapolated:
 * the result is undefined, and the caller reports the consumption as unknown.
 */
export function interpolateFuel(profile: { knots: number; tonnesPerHour: number }[] | undefined, knots: number) {
  if (!profile?.length) return undefined;
  const points = [...profile].sort((a, b) => a.knots - b.knots);
  const eps = 1e-9;
  if (knots < points[0].knots - eps || knots > points.at(-1)!.knots + eps) return undefined;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[i + 1];
    if (Math.abs(knots - a.knots) <= eps) return a.tonnesPerHour;
    if (b && knots < b.knots) return a.tonnesPerHour + (b.tonnesPerHour - a.tonnesPerHour) * (knots - a.knots) / (b.knots - a.knots);
  }
  return points.at(-1)!.tonnesPerHour;
}

/** Consumption rates of one entity in a context. Only configured rules and ship fuel profiles consume anything. */
export function entityRates(entity: MilitaryEntity, index: Map<string, MilitaryRecord>, ctx: ConsumptionContext): Rate[] {
  const rates: Rate[] = [];
  if (ctx.activity === 'Moving' && entity.kind === 'ship') {
    const template = entity.templateId ? index.get(entity.templateId) : undefined;
    const profile = effectiveShip(entity, template).fuelProfile;
    if (profile?.length && ctx.metersPerHour !== undefined) {
      const knots = ctx.metersPerHour / KNOT_METRES_PER_HOUR;
      const tph = interpolateFuel(profile, knots);
      const known = profile.map((item) => item.knots);
      rates.push({ entityId: entity.id, resourceId: shipFuelResource, perSecond: (tph ?? 0) / 3600, perMetre: 0, source: 'Ship class fuel profile',
        unknown: tph === undefined ? entity.name + ': fuel consumption at ' + fmt(knots) + ' kn is outside the configured fuel profile (' +
          fmt(Math.min(...known)) + '–' + fmt(Math.max(...known)) + ' kn). Extend the profile or change the speed.' : undefined });
    }
  }
  const rules = effectiveRules(entity, index);
  for (const resourceId of new Set(rules.map((rule) => rule.resourceId))) {
    const own = rules.filter((rule) => rule.resourceId === resourceId);
    const rule = own.find((item) => item.activity === ctx.activity) ??
      (fallback.has(ctx.activity) ? own.find((item) => item.activity === 'Stationary') : undefined);
    if (!rule) continue;
    if (rule.activity === 'Moving' && (rule.modes ? !ctx.modeId || !rule.modes.includes(ctx.modeId) : !!ctx.railway)) continue;
    const terrain = rule.terrainModifiers && ctx.terrain !== undefined ? rule.terrainModifiers[ctx.terrain] ?? 1 : 1;
    const perSecond = (rule.perHour ?? 0) / 3600, perMetre = rule.activity === 'Moving' ? (rule.perKm ?? 0) / 1000 * terrain : 0;
    if (perSecond > 0 || perMetre > 0) rates.push({ entityId: entity.id, resourceId, perSecond, perMetre,
      source: rule.activity + ' rule' + (rule.status ? ' (' + rule.status.toLowerCase() + ')' : '') });
  }
  return rates;
}

export type LedgerEntry = {
  entityId: string; name: string; resourceId: string; resource: string; unit: string; tracked: boolean;
  before?: number; used: number; after?: number; reserve: number; capacity?: number; byActivity: Record<string, number>;
};
export type ResourceLimit = { entityId: string; name: string; resourceId: string; resource: string; message: string; at?: string };
export type ResourceSummary = { entries: LedgerEntry[]; limit?: ResourceLimit; shortages: ResourceLimit[]; unknown: string[]; untracked: string[] };
export const emptySummary = (): ResourceSummary => ({ entries: [], shortages: [], unknown: [], untracked: [] });

/**
 * Running consumption for one simulation. It reads authoritative quantities once and accumulates use, so a simulation
 * never charges more than what is available above the reserve, and every charge corresponds to simulated activity.
 */
export class ResourceTracker {
  private index: Map<string, MilitaryRecord>;
  private states = new Map<string, ResourceState | undefined>();
  readonly ledger = new Map<string, LedgerEntry>();
  readonly unknown = new Set<string>();
  readonly untracked = new Set<string>();
  limit?: ResourceLimit;
  shortages: ResourceLimit[] = [];
  constructor(records: MilitaryRecord[], private settings: Military['settings'], readonly consumers: MilitaryEntity[]) {
    this.index = entityIndex(records);
  }
  private state(entityId: string, resourceId: string) {
    const key = entityId + '\u0000' + resourceId;
    if (!this.states.has(key)) {
      const entity = asEntity(this.index.get(entityId));
      this.states.set(key, entity && resourceState(entity, resourceId, this.index, this.settings));
    }
    return this.states.get(key);
  }
  private entry(rate: Rate) {
    const key = rate.entityId + '\u0000' + rate.resourceId;
    let entry = this.ledger.get(key);
    if (!entry) {
      const state = this.state(rate.entityId, rate.resourceId);
      const definition = resourceDefinition(rate.resourceId, this.settings);
      entry = { entityId: rate.entityId, name: this.index.get(rate.entityId)?.name ?? rate.entityId, resourceId: rate.resourceId,
        resource: definition?.name ?? rate.resourceId, unit: definition?.unit ?? '', tracked: state?.quantity !== undefined,
        before: state?.quantity, used: 0, after: state?.quantity, reserve: state?.reserve ?? 0, capacity: state?.capacity, byActivity: {} };
      this.ledger.set(key, entry);
    }
    return entry;
  }
  /** Rates of every consumer in a context. Unknown rates of tracked inventories are reported separately. */
  rates(ctx: ConsumptionContext) {
    const rates = this.consumers.flatMap((entity) => entityRates(entity, this.index, ctx));
    for (const rate of rates) {
      const entry = this.entry(rate);
      if (!entry.tracked) this.untracked.add(entry.name + ' · ' + entry.resource);
      if (rate.unknown) this.unknown.add(rate.unknown);
    }
    return rates;
  }
  /** Quantity above the reserve still available to `rate` (Infinity for untracked inventories). */
  available(rate: Rate, respectReserve = true) {
    const entry = this.entry(rate);
    if (!entry.tracked) return Infinity;
    return Math.max(0, entry.before! - entry.used - (respectReserve ? entry.reserve : 0));
  }
  /** A blocking reason when a tracked inventory's consumption is unknown at this speed or mode. */
  blocking(rates: Rate[]) {
    return rates.find((rate) => rate.unknown && this.entry(rate).tracked)?.unknown;
  }
  /** Greatest distance (metres) that can be travelled at `metersPerHour` before an inventory reaches its reserve. */
  maxMetres(rates: Rate[], metersPerHour: number) {
    let best = Infinity, limiting: Rate | undefined;
    for (const rate of rates) {
      const perMetre = rate.perMetre + rate.perSecond * 3600 / metersPerHour;
      if (!(perMetre > 0)) continue;
      const metres = this.available(rate) / perMetre;
      if (metres < best) { best = metres; limiting = rate; }
    }
    return { metres: best, limiting };
  }
  /** Greatest duration (seconds) of a time-based activity before an inventory reaches its reserve. */
  maxSeconds(rates: Rate[], respectReserve = true) {
    let best = Infinity, limiting: Rate | undefined;
    for (const rate of rates) {
      if (!(rate.perSecond > 0)) continue;
      const seconds = this.available(rate, respectReserve) / rate.perSecond;
      if (seconds < best) { best = seconds; limiting = rate; }
    }
    return { seconds: best, limiting };
  }
  /** Charge actual use for `seconds` of activity covering `metres`. Untracked inventories are only recorded. */
  charge(rates: Rate[], activity: ResourceActivity, seconds: number, metres = 0, respectReserve = true) {
    for (const rate of rates) {
      const entry = this.entry(rate);
      let amount = rate.perSecond * seconds + rate.perMetre * metres;
      if (!(amount > 0)) continue;
      if (entry.tracked) amount = Math.min(amount, Math.max(0, entry.before! - entry.used - (respectReserve ? entry.reserve : 0)));
      entry.used += amount;
      entry.byActivity[activity] = (entry.byActivity[activity] ?? 0) + amount;
      if (entry.tracked) entry.after = Math.max(0, entry.before! - entry.used);
    }
  }
  /** Record the inventory that stopped the activity. */
  exhausted(rate: Rate, at?: string): ResourceLimit {
    const entry = this.entry(rate);
    const reserve = entry.reserve > 0 ? 'its reserve of ' + round(entry.reserve) + ' ' + entry.unit : 'zero';
    const limit = { entityId: entry.entityId, name: entry.name, resourceId: entry.resourceId, resource: entry.resource, at,
      message: 'Resources exhausted: ' + entry.name + ' · ' + entry.resource + ' reached ' + reserve + '.' };
    this.limit ??= limit;
    return limit;
  }
  summary(): ResourceSummary {
    return { entries: [...this.ledger.values()].filter((item) => item.used > 0 || item.tracked && item.before! <= item.reserve),
      limit: this.limit, shortages: this.shortages, unknown: [...this.unknown], untracked: [...this.untracked] };
  }
}
export const round = (value: number) => Math.round(value * 1000) / 1000;

/** Merge per-step summaries of one subject into one. Later `before` values are ignored: the first one is authoritative. */
export function mergeSummaries(items: ResourceSummary[]): ResourceSummary {
  const out = emptySummary(), entries = new Map<string, LedgerEntry>();
  for (const item of items) {
    for (const entry of item.entries) {
      const key = entry.entityId + '\u0000' + entry.resourceId, prior = entries.get(key);
      if (!prior) { entries.set(key, { ...entry, byActivity: { ...entry.byActivity } }); continue; }
      prior.used += entry.used; prior.after = entry.after;
      for (const [activity, amount] of Object.entries(entry.byActivity)) prior.byActivity[activity] = (prior.byActivity[activity] ?? 0) + amount;
    }
    out.limit ??= item.limit;
    out.shortages.push(...item.shortages);
    out.unknown.push(...item.unknown.filter((text) => !out.unknown.includes(text)));
    out.untracked.push(...item.untracked.filter((text) => !out.untracked.includes(text)));
  }
  out.entries = [...entries.values()];
  return out;
}

/**
 * Write tracked consumption to the authoritative inventories. Untracked inventories (unknown quantity) stay unknown.
 * Returns the same array when nothing changed.
 */
export function applyConsumption(records: MilitaryRecord[], summary: ResourceSummary, settings?: Military['settings']) {
  const changes = summary.entries.filter((item) => item.tracked && item.used > 0);
  if (!changes.length) return records;
  const byEntity = new Map<string, LedgerEntry[]>();
  for (const item of changes) byEntity.set(item.entityId, [...byEntity.get(item.entityId) ?? [], item]);
  const index = entityIndex(records);
  return records.map((record) => {
    const entity = asEntity(record), own = byEntity.get(record.id);
    if (!entity || !own) return record;
    let next = entity;
    for (const item of own) {
      const state = resourceState(next, item.resourceId, index, settings);
      next = withQuantity(next, item.resourceId, Math.max(0, (state?.quantity ?? 0) - item.used), settings);
    }
    return { ...next, ...recordMetadata('consumption', record), lastAction: 'consumption' } as MilitaryRecord;
  });
}

/** Journal changes describing consumed inventories. */
export function consumptionChanges(summary: ResourceSummary) {
  return summary.entries.filter((item) => item.used > 0).map((item) => ({ recordId: item.entityId, name: item.name,
    fields: { ['inventory:' + item.resourceId]: { before: item.before, after: item.tracked ? item.after : undefined },
      ['consumed:' + item.resourceId]: { after: { quantity: round(item.used), unit: item.unit, byActivity: item.byActivity, tracked: item.tracked } } } }));
}

/** The entities whose inventories a moving subject consumes: active participants holding direct or aggregate resources. */
export function movementConsumers(subject: { active: MilitaryEntity[]; roles: Record<string, string[]> } | undefined) {
  return subject ? subject.active.filter((item) => subject.roles[item.id]?.some((role) => role === 'direct-resources' || role === 'aggregate-resources')) : [];
}

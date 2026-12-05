import { airfieldOf, performance } from '../aviation/characteristics.js';
import type { Scenario } from '../model.js';
import { profileFor } from '../mobility/evaluate.js';
import { effectiveShip } from '../military/operations.js';
import { isEntity, type MilitaryEntity, type MilitaryRecord } from '../military/schema.js';
import { effectiveRules, resourceState } from '../resources/catalog.js';
import { resourceIds } from '../resources/definitions.js';
import { gameplayPrefix } from '../military/gameplay.js';
import type { SimulationUse } from './dictionary.js';
import { provisionalKeys } from './apply.js';

/**
 * Operational data completeness: for every unit, whether the characteristics each simulation subsystem needs are
 * configured. It reads the same resolution the simulation uses (templates, overrides, profiles, rules) and never
 * infers a value.
 *
 * Complete: every needed value is known and none is provisional. Provisional: known, but some values are provisional
 * gameplay values. Partial: some values are missing but the operation can still run with warnings. Unknown: nothing
 * is configured, and the operation runs without that aspect (for example, without consumption). Blocked: the
 * operation cannot be executed until a value is supplied.
 */
export const completenessStates = ['Complete', 'Provisional', 'Partial', 'Unknown', 'Blocked'] as const;
export type CompletenessState = typeof completenessStates[number];
export type UseCheck = { use: SimulationUse; state: CompletenessState; missing: string[]; provisional: string[] };
export type CompletenessRow = { recordId: string; name: string; kind: MilitaryEntity['kind']; factionId?: string; templateIds: string[];
  checks: UseCheck[]; worst: CompletenessState };

type Need = { label: string; known: boolean; essential?: boolean; provisional?: boolean };
const rank: Record<CompletenessState, number> = { Complete: 0, Provisional: 1, Partial: 2, Unknown: 3, Blocked: 4 };
function judge(use: SimulationUse, needs: Need[]): UseCheck {
  const missing = needs.filter((item) => !item.known);
  const provisional = needs.filter((item) => item.known && item.provisional).map((item) => item.label);
  const state: CompletenessState = missing.some((item) => item.essential) ? 'Blocked' : missing.length === needs.length ? 'Unknown'
    : missing.length ? 'Partial' : provisional.length ? 'Provisional' : 'Complete';
  return { use, state, missing: missing.map((item) => item.label), provisional };
}
const known = (value: unknown) => value !== undefined && value !== null && !(Array.isArray(value) && !value.length);
const gameplay = (id?: string) => !!id?.startsWith(gameplayPrefix);

export function scenarioCompleteness(s: Pick<Scenario, 'military' | 'mobility'>): CompletenessRow[] {
  const records = s.military.records, index = new Map(records.map((item) => [item.id, item]));
  const settings = s.military.settings;
  const rows: CompletenessRow[] = [];
  const consumption = (entity: MilitaryEntity, resourceId: string, use: SimulationUse, label: string) => {
    const rules = effectiveRules(entity, index).filter((rule) => rule.resourceId === resourceId);
    const state = resourceState(entity, resourceId, index, settings);
    return judge(use, [
      { label: label + ' consumption rule', known: rules.length > 0, provisional: rules.some((rule) => rule.status !== 'Approved') },
      { label: label + ' quantity', known: state?.quantity !== undefined, provisional: !!(entity.additional.gameplay as { inventories?: string[] } | undefined)?.inventories?.includes(resourceId) },
    ]);
  };
  for (const record of records) {
    if (!isEntity(record)) continue;
    const checks: UseCheck[] = [];
    const templateIds: string[] = [];
    if (record.kind === 'ground') {
      if (record.templateId) templateIds.push(record.templateId);
      const resolved = profileFor(s.mobility, record, index);
      const profile = resolved && 'profile' in resolved ? resolved.profile : undefined;
      const provisional = !!profile && profile.status !== 'Approved';
      checks.push(judge('Ground movement', [
        { label: 'Mobility profile', known: !!profile, essential: true, provisional },
        { label: 'Road movement rate', known: profile?.roadMetersPerHour !== undefined, provisional },
        { label: 'Off-road movement rate', known: profile?.offRoadMetersPerHour !== undefined, provisional },
        { label: 'Terrain modifiers', known: !!profile && Object.keys(profile.terrainModifiers).length > 0, provisional },
      ]));
      if (profile) checks.push(judge('Railway transportation', [
        { label: 'Railway eligibility', known: profile.railway.eligible, essential: true, provisional },
        { label: 'Railway rate', known: profile.railway.metersPerHour !== undefined, essential: true, provisional },
        { label: 'Loading and unloading delays', known: profile.railway.loadingSeconds !== undefined && profile.railway.unloadingSeconds !== undefined, provisional },
      ]));
      checks.push(consumption(record, resourceIds.supplies, 'Supply consumption', 'Supply'));
      checks.push(consumption(record, resourceIds.groundFuel, 'Fuel consumption', 'Ground fuel'));
    } else if (record.kind === 'ship') {
      const template = index.get(record.templateId ?? '');
      if (record.templateId) templateIds.push(record.templateId);
      const spec = effectiveShip(record, template);
      const marked = template ? provisionalKeys(template) : new Set<string>();
      const own = record.overrides as Record<string, unknown>;
      const prov = (key: string) => marked.has(key) && own[key] === undefined;
      checks.push(judge('Naval movement', [
        { label: 'Ship class', known: template?.kind === 'ship-class' },
        { label: 'Maximum speed', known: known(spec.maximumKnots), essential: true, provisional: prov('maximumKnots') },
        { label: 'Cruising speed', known: known(spec.cruisingKnots), provisional: prov('cruisingKnots') },
      ]));
      const fuel = resourceState(record, resourceIds.navalFuel, index, settings);
      checks.push(judge('Fuel consumption', [
        { label: 'Fuel curve', known: known(spec.fuelProfile), provisional: prov('fuelProfile') },
        { label: 'Fuel capacity', known: known(spec.fuelCapacityTonnes), provisional: prov('fuelCapacityTonnes') },
        { label: 'Fuel on board', known: fuel?.quantity !== undefined },
      ]));
      if (spec.carrierCapable) checks.push(judge('Airfield and carrier operations', [
        { label: 'Aircraft capacity', known: known(spec.aircraftCapacity) },
        { label: 'Launch rate', known: known(spec.launchPerHour) }, { label: 'Recovery rate', known: known(spec.recoveryPerHour) },
      ]));
    } else if (record.kind === 'naval') {
      const members = records.filter((item) => item.kind === 'ship' && 'position' in item && item.position.mode === 'formation-relative' && item.position.formationId === record.id);
      if (!members.length) checks.push(judge('Naval movement', [
        { label: 'Aggregate maximum speed', known: known(record.aggregateMaximumKnots), essential: true },
        { label: 'Aggregate cruising speed', known: known(record.aggregateCruisingKnots) },
      ]));
    } else if (record.kind === 'air') {
      const types = record.aircraft.map((row) => index.get(row.templateId)).filter((item): item is Extract<MilitaryRecord, { kind: 'aircraft-type' }> => item?.kind === 'aircraft-type');
      templateIds.push(...types.map((item) => item.id));
      const needs: Need[] = [{ label: 'Aircraft type', known: types.length > 0, essential: true }];
      const fuel: Need[] = [];
      const field: Need[] = [];
      for (const type of types) {
        const perf = performance(type);
        const p = (value: { value?: number; provisional: boolean }, label: string, essential = false): Need => ({ label: type.name + ': ' + label, known: value.value !== undefined, provisional: value.provisional, essential });
        needs.push(p(perf.cruisingKnots, 'cruising speed', true), { ...p(perf.radiusKm, 'combat radius'), known: perf.radiusKm.value !== undefined || perf.ferryKm.value !== undefined },
          p(perf.enduranceHours, 'endurance'));
        fuel.push(p(perf.fuelCapacityLitres, 'fuel capacity'), { label: type.name + ': fuel consumption', known: perf.litresPerHour.value !== undefined || !!perf.fuelProfile?.length,
          provisional: (type.specs.provisional ?? []).includes('fuelProfile') });
        field.push(p(perf.minimumRunwayMeters, 'minimum runway'), { label: type.name + ': carrier compatibility', known: type.specs.carrierCapable !== undefined });
      }
      checks.push(judge('Air mission planning', needs));
      if (fuel.length) checks.push(judge('Fuel consumption', fuel));
      if (field.length) checks.push(judge('Airfield and carrier operations', field));
    } else if (record.kind === 'installation') {
      const airfield = airfieldOf(record, index);
      if (airfield) {
        const capability = record.capabilities.find((item) => item.aviation ?? item.category.toLowerCase() === 'airfield');
        templateIds.push(...record.capabilities.map((item) => item.templateId).filter((v): v is string => !!v));
        const provisional = gameplay(capability?.templateId);
        const inline = (key: 'runwayMeters' | 'aircraftCapacity' | 'launchPerHour' | 'recoveryPerHour') => provisional && capability?.[key] === undefined;
        checks.push(judge('Airfield and carrier operations', [
          { label: 'Runway length', known: airfield.runwayMeters !== undefined, provisional: inline('runwayMeters') },
          { label: 'Aircraft capacity', known: airfield.capacity !== undefined && Number.isFinite(airfield.capacity), provisional: inline('aircraftCapacity') },
          { label: 'Launch rate', known: airfield.launchPerHour !== undefined, provisional: inline('launchPerHour') },
          { label: 'Recovery rate', known: airfield.recoveryPerHour !== undefined, provisional: inline('recoveryPerHour') },
        ]));
      }
    }
    if (!checks.length) continue;
    const worst = checks.reduce<CompletenessState>((acc, item) => rank[item.state] > rank[acc] ? item.state : acc, 'Complete');
    rows.push({ recordId: record.id, name: record.name, kind: record.kind, factionId: 'factionId' in record ? record.factionId : undefined,
      templateIds: [...new Set(templateIds)], checks, worst });
  }
  return rows;
}

/** Totals by use and state, for the dashboard header. */
export function completenessSummary(rows: CompletenessRow[]) {
  const summary: Partial<Record<SimulationUse, Record<CompletenessState, number>>> = {};
  for (const row of rows) for (const check of row.checks) {
    const bucket = summary[check.use] ??= { Complete: 0, Provisional: 0, Partial: 0, Unknown: 0, Blocked: 0 };
    bucket[check.state]++;
  }
  return summary;
}

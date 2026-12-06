import { effectiveShip } from '../military/operations.js';
import { shipFuelResource } from '../military/statistics.js';
import { isEntity, type ConsumptionRule, type Military, type MilitaryEntity, type MilitaryRecord } from '../military/schema.js';

export { builtInResources, resourceCatalog, resourceDefinition, resourceIds, unitFactor, type ResourceDefinition } from './definitions.js';
import { resourceDefinition, unitFactor } from './definitions.js';

type Settings = Military['settings'];
type Row = MilitaryEntity['inventories'][number];
const templateOf = (entity: MilitaryEntity, index: Map<string, MilitaryRecord>) =>
  'templateId' in entity && entity.templateId ? index.get(entity.templateId) : undefined;

/**
 * The resource state of one entity for one resource, in the base unit. `quantity` is undefined when no row exists or
 * the row records an unknown amount; zero is a known, exhausted quantity. Capacity and reserve inherit from the
 * entity's resource profile, then its template, then (for ship fuel) the ship class fuel capacity.
 */
export type ResourceState = {
  entityId: string; resourceId: string; name: string; unit: string; tracked: boolean; quantity?: number;
  capacity?: number; reserve: number; rowIndex: number; factor: number; capacitySource?: 'Inventory' | 'Entity' | 'Template' | 'Ship class';
};
export function resourceState(entity: MilitaryEntity, resourceId: string, index: Map<string, MilitaryRecord>, settings?: Settings): ResourceState | undefined {
  const definition = resourceDefinition(resourceId, settings);
  if (!definition) return undefined;
  const rowIndex = entity.inventories.findIndex((row) => row.resourceId === resourceId);
  const row: Row | undefined = entity.inventories[rowIndex];
  const factor = row ? unitFactor(definition, row.unit) : 1;
  const template = templateOf(entity, index);
  const own = entity.resourceProfile?.capacities.find((item) => item.resourceId === resourceId);
  const inherited = template && 'resourceProfile' in template ? template.resourceProfile?.capacities.find((item) => item.resourceId === resourceId) : undefined;
  const convert = (value: number | undefined, unit?: string) => {
    if (value === undefined) return undefined;
    const f = unit ? unitFactor(definition, unit) : 1;
    return f === undefined ? undefined : value * f;
  };
  let capacity: number | undefined, capacitySource: ResourceState['capacitySource'];
  if (row?.capacity !== undefined && factor !== undefined) { capacity = row.capacity * factor; capacitySource = 'Inventory'; }
  else if (own?.capacity !== undefined) { capacity = convert(own.capacity, own.unit); capacitySource = 'Entity'; }
  else if (inherited?.capacity !== undefined) { capacity = convert(inherited.capacity, inherited.unit); capacitySource = 'Template'; }
  else if (resourceId === shipFuelResource && entity.kind === 'ship') {
    // Propulsion bunkers plus, for oilers, transferable fuel cargo: both live in the unified ship fuel inventory.
    const spec = effectiveShip(entity, template);
    capacity = spec.fuelCapacityTonnes === undefined ? undefined : spec.fuelCapacityTonnes + (spec.tankerCapacityTonnes ?? 0);
    if (capacity !== undefined) capacitySource = 'Ship class';
  }
  const reserve = (row?.reserve !== undefined && factor !== undefined ? row.reserve * factor : undefined) ??
    convert(own?.reserve, own?.unit) ?? convert(inherited?.reserve, inherited?.unit) ?? 0;
  return { entityId: entity.id, resourceId, name: definition.name, unit: definition.unit, tracked: !!row && factor !== undefined,
    quantity: row?.quantity !== undefined && factor !== undefined ? row.quantity * factor : undefined,
    capacity, capacitySource, reserve, rowIndex, factor: factor ?? 1 };
}

/**
 * Effective consumption rules: template rules, replaced per (resource, activity) by the entity's own rules. Ship fuel
 * while moving always derives from the ship class fuel profile and is not configured by rules.
 */
export function effectiveRules(entity: MilitaryEntity, index: Map<string, MilitaryRecord>): ConsumptionRule[] {
  const template = templateOf(entity, index);
  const inherited = template && 'resourceProfile' in template ? template.resourceProfile?.rules ?? [] : [];
  const own = entity.resourceProfile?.rules ?? [];
  const key = (rule: ConsumptionRule) => rule.resourceId + ':' + rule.activity;
  const owned = new Set(own.map(key));
  return [...inherited.filter((rule) => !owned.has(key(rule))), ...own]
    .filter((rule) => !(entity.kind === 'ship' && rule.resourceId === shipFuelResource && rule.activity === 'Moving'));
}

/** Resources an entity is configured to consume or hold. */
export function resourcesOf(entity: MilitaryEntity, index: Map<string, MilitaryRecord>) {
  const ids = new Set<string>(effectiveRules(entity, index).map((rule) => rule.resourceId));
  for (const row of entity.inventories) if (row.resourceId) ids.add(row.resourceId);
  if (entity.kind === 'ship' && effectiveShip(entity, templateOf(entity, index)).fuelProfile?.length) ids.add(shipFuelResource);
  return [...ids];
}

/** Set an inventory quantity (base unit) on an entity, creating the row when needed. Used by consumption and replenishment. */
export function withQuantity(entity: MilitaryEntity, resourceId: string, quantity: number, settings?: Settings): MilitaryEntity {
  const definition = resourceDefinition(resourceId, settings)!;
  const index = entity.inventories.findIndex((row) => row.resourceId === resourceId);
  const row = entity.inventories[index];
  const factor = row ? unitFactor(definition, row.unit) ?? 1 : 1;
  const value = Math.max(0, Math.round(quantity / factor * 1e9) / 1e9);
  const inventories = row ? entity.inventories.map((item, i) => i === index ? { ...item, quantity: value } : item)
    : [...entity.inventories, { resource: definition.name, resourceId, unit: definition.unit, quantity: value }];
  return { ...entity, inventories } as MilitaryEntity;
}

export const entityIndex = (records: MilitaryRecord[]) => new Map(records.map((item) => [item.id, item]));
export const asEntity = (record: MilitaryRecord | undefined) => record && isEntity(record) ? record : undefined;

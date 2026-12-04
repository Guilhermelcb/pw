import type { Military } from '../military/schema.js';

/**
 * Shared resource catalog for ground, naval and air operations. Built-in definitions give the base unit in which
 * capacities, reserves and consumption rules are expressed. Inventory rows in other units convert through the listed
 * factors; mass and volume are never converted into each other because that would require an assumed density.
 */
export const resourceIds = { navalFuel: 'ship-fuel', groundFuel: 'ground-fuel', aviationFuel: 'aviation-fuel', supplies: 'general-supplies' } as const;
export type ResourceDefinition = { id: string; name: string; unit: string; category?: string; conversions: Record<string, number>; builtIn?: boolean };
export const builtInResources: ResourceDefinition[] = [
  { id: resourceIds.navalFuel, name: 'Ship fuel', unit: 't', category: 'Naval fuel', conversions: { kg: 0.001 }, builtIn: true },
  { id: resourceIds.groundFuel, name: 'Ground fuel', unit: 'L', category: 'Ground fuel', conversions: { m3: 1000, kL: 1000 }, builtIn: true },
  { id: resourceIds.aviationFuel, name: 'Aviation fuel', unit: 'L', category: 'Aviation fuel', conversions: { m3: 1000, kL: 1000 }, builtIn: true },
  { id: resourceIds.supplies, name: 'General supplies', unit: 't', category: 'Supplies', conversions: { kg: 0.001 }, builtIn: true },
];

type Settings = Military['settings'];
/** Built-in definitions, shadowed by scenario definitions with the same ID (ship fuel is always built in). */
export function resourceCatalog(settings?: Settings): ResourceDefinition[] {
  const custom = settings?.resources ?? [];
  return [...builtInResources.filter((item) => item.id === resourceIds.navalFuel || !custom.some((other) => other.id === item.id)),
    ...custom.filter((item) => item.id !== resourceIds.navalFuel).map((item) => ({ ...item, conversions: item.conversions ?? {} }))];
}
export const resourceDefinition = (id: string, settings?: Settings) => resourceCatalog(settings).find((item) => item.id === id);

/** Factor converting a quantity in `unit` into the definition's base unit, or undefined when incompatible. */
export function unitFactor(definition: ResourceDefinition, unit: string) {
  if (unit === definition.unit) return 1;
  const key = Object.keys(definition.conversions).find((item) => item.toLowerCase() === unit.toLowerCase());
  if (key) return definition.conversions[key];
  return unit.toLowerCase() === definition.unit.toLowerCase() ? 1 : undefined;
}

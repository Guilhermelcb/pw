import { isEntity, isTemplate, type Military, type MilitaryRecord } from './schema.js';
import { resourceCatalog, unitFactor } from '../resources/definitions.js';

type Squadron = Extract<MilitaryRecord, { kind: 'air' }>;
const aircraftKeys = ['authorized', 'present', 'operational', 'damaged'] as const;
export function aircraftStrength(unit: Squadron) {
  const reported = { authorized: unit.authorizedAircraft, present: unit.presentAircraft,
    operational: unit.operationalAircraft, damaged: unit.damagedAircraft };
  return Object.fromEntries(aircraftKeys.map((key) => {
    const values = unit.aircraft.map((row) => row[key] ?? (key === 'present' ? row.quantity : undefined));
    const known = values.filter((value): value is number => value !== undefined);
    const detailed = known.length ? known.reduce((sum, count) => sum + count, 0) : undefined;
    const complete = !!unit.compositionComplete && values.length > 0 && known.length === values.length;
    return [key, { reported: reported[key], detailed, complete, value: complete ? detailed : reported[key],
      conflict: complete && reported[key] !== undefined && reported[key] !== detailed }];
  })) as Record<typeof aircraftKeys[number], { reported?: number; detailed?: number; complete: boolean; value?: number; conflict: boolean }>;
}

const fuelLabels = new Set(['fuel', 'fuel oil', 'diesel', 'ship fuel']);
export const shipFuelResource = 'ship-fuel';
type Ship = Extract<MilitaryRecord, { kind: 'ship' }>;
type Inventory = Ship['inventories'][number];
export function fuelQuantity(row: Inventory) {
  if (row.quantity === undefined) return undefined;
  return row.unit.toLowerCase() === 't' ? row.quantity : row.unit.toLowerCase() === 'kg' ? row.quantity / 1000 : undefined;
}

export function normalizeFuel(record: MilitaryRecord): MilitaryRecord {
  if (record.kind !== 'ship' || record.fuelTonnes === undefined) return record;
  const { fuelTonnes, ...ship } = record;
  const candidates = ship.inventories.filter((row) => row.resourceId === shipFuelResource || fuelLabels.has(row.resource.trim().toLowerCase()));
  const tagged = candidates.filter((row) => row.resourceId === shipFuelResource);
  if (!candidates.length) return { ...ship, inventories: [...ship.inventories, {
    resource: 'Ship fuel', resourceId: shipFuelResource, unit: 't', quantity: fuelTonnes,
  }] };
  const chosen = tagged.length === 1 ? tagged[0] : candidates.length === 1 ? candidates[0] : undefined;
  const usable = chosen && fuelQuantity(chosen) !== undefined;
  const fuelReview = !usable || candidates.length > 1 || fuelQuantity(chosen!) !== fuelTonnes
    ? { formerFuelTonnes: fuelTonnes, candidates } : ship.fuelReview;
  return { ...ship, inventories: usable ? ship.inventories.map((row) => row === chosen ? { ...row, resourceId: shipFuelResource } : row) : ship.inventories, fuelReview };
}

/**
 * The row's quantity in its resource definition's base unit. Undefined when the unit is incompatible or the resource ID
 * is unknown; `quantity` is undefined when the row records an unknown amount.
 */
export function inventoryBasis(row: Inventory, resources: NonNullable<NonNullable<Military['settings']>['resources']>): { unit: string; quantity?: number; name: string } | undefined {
  if (!row.resourceId) return { unit: row.unit, quantity: row.quantity, name: row.resource };
  const definition = resourceCatalog({ resources }).find((item) => item.id === row.resourceId);
  const factor = definition && unitFactor(definition, row.unit);
  if (!definition || factor === undefined) return undefined;
  const quantity = row.quantity === undefined ? undefined : row.quantity * factor;
  return quantity !== undefined && !Number.isFinite(quantity) ? undefined : { unit: definition.unit, quantity, name: definition.name };
}

export function effectiveCustomValues(record: MilitaryRecord, template?: MilitaryRecord) {
  const settings = template && isTemplate(template) ? template : isTemplate(record) ? record : undefined;
  const values: Record<string, unknown> = Object.fromEntries(settings?.fields.flatMap((field) =>
    field.default === undefined ? [] : [[field.key, field.default]]) ?? []);
  return { ...values, ...settings?.values, ...(isEntity(record) ? record.customValues : undefined) };
}

export function aggregateFormation(records: MilitaryRecord[], settings?: Military['settings'], referenceRecords = records) {
  const index = new Map(referenceRecords.map((record) => [record.id, record]));
  let personnel = 0, knownGround = 0, ground = 0, reportedGround = 0, aircraft = 0, knownAir = 0, air = 0;
  const equipment = new Map<string, number>();
  const airTypes = new Map<string, { present?: number; operational?: number; damaged?: number; unknown: number }>();
  const shipTypes = new Map<string, number>(), statuses = new Map<string, number>();
  const inventory = new Map<string, { name: string; unit: string; quantity: number; unknown: number }>();
  let formations = 0, units = 0, reportedEquipment = 0;
  for (const record of records) {
    if (!isEntity(record)) continue;
    statuses.set(record.status, (statuses.get(record.status) ?? 0) + 1);
    if (record.kind === 'ground' || record.kind === 'naval') formations++;
    else if (record.kind !== 'installation') units++;
    if (record.kind === 'ground') {
      if (record.strength.basis === 'Aggregate') {
        if (record.strength.present !== undefined) reportedGround++;
        if (record.equipment.length) reportedEquipment++;
      } else {
        ground++;
        if (record.strength.present !== undefined) { knownGround++; personnel += record.strength.present; }
        for (const item of record.equipment) equipment.set(item.templateId, (equipment.get(item.templateId) ?? 0) + item.quantity);
      }
    }
    if (record.kind === 'ship') {
      const template = index.get(record.templateId ?? '');
      const kind = record.overrides.category || (template?.kind === 'ship-class' ? template.specs.category : undefined)
        || record.classification || record.templateId || 'Unclassified';
      shipTypes.set(kind, (shipTypes.get(kind) ?? 0) + 1);
    }
    if (record.kind === 'air') {
      air++;
      const strength = aircraftStrength(record);
      if (strength.present.value !== undefined) { knownAir++; aircraft += strength.present.value; }
      for (const item of record.aircraft) {
        const total = airTypes.get(item.templateId) ?? { unknown: 0 };
        const quantity = item.present ?? item.quantity;
        if (quantity === undefined) total.unknown++;
        else total.present = (total.present ?? 0) + quantity;
        if (item.operational !== undefined) total.operational = (total.operational ?? 0) + item.operational;
        if (item.damaged !== undefined) total.damaged = (total.damaged ?? 0) + item.damaged;
        airTypes.set(item.templateId, total);
      }
    }
    for (const row of record.inventories) {
      const basis = inventoryBasis(row, settings?.resources ?? []);
      if (!basis) continue;
      const key = JSON.stringify([row.resourceId ?? row.resource.trim().toLowerCase(), basis.unit]);
      const prior = inventory.get(key);
      inventory.set(key, { name: basis.name, unit: basis.unit, quantity: (prior?.quantity ?? 0) + (basis.quantity ?? 0),
        unknown: (prior?.unknown ?? 0) + (basis.quantity === undefined ? 1 : 0) });
    }
  }
  return { formations, units, personnel: knownGround ? personnel : undefined, knownGround, ground,
    reportedGround, reportedEquipment, equipment, aircraft: knownAir ? aircraft : undefined, knownAir, air, airTypes, shipTypes, statuses, inventory };
}

export function hierarchicalStrength(root: MilitaryRecord, children: ReadonlyMap<string, MilitaryRecord[]>) {
  type Totals = { personnel?: number; equipment: Map<string, number> };
  const totals = new Map<string, Totals>();
  const queue = [root];
  const visited = new Set([root.id]);
  let modeled: number | undefined, equipment = new Map<string, number>();
  const add = (total: number | undefined, value: number | undefined) => value === undefined ? total : (total ?? 0) + value;
  const merge = (target: Map<string, number>, source: Map<string, number>) => {
    for (const [kind, count] of source) target.set(kind, (target.get(kind) ?? 0) + count);
  };
  for (let i = 0; i < queue.length; i++) {
    for (const child of children.get(queue[i].id) ?? []) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      queue.push(child);
    }
  }
  const modeledEquipment = new Map<string, number>();
  for (const item of queue.reverse()) {
    const group = item.kind === 'ground' ? item : undefined;
    const report = group?.strength.basis === 'Aggregate';
    const reported = group?.strength.reportedPresent ?? (report ? group?.strength.present : undefined);
    const reportedEquipment = group?.reportedEquipment ?? (report ? group?.equipment : undefined);
    equipment = new Map();
    let known = report ? undefined : group?.strength.present;
    if (!report && group) {
      modeled = add(modeled, known);
      for (const part of group.equipment) equipment.set(part.templateId, (equipment.get(part.templateId) ?? 0) + part.quantity);
      merge(modeledEquipment, equipment);
    }
    for (const child of children.get(item.id) ?? []) {
      const total = totals.get(child.id);
      if (total) { known = add(known, total.personnel); merge(equipment, total.equipment); }
    }
    const preferReport = !!group && (group.strength.authority === 'Reported' ||
      (group.strength.authority !== 'Modeled' && group.strength.coverage !== 'Complete'));
    if (preferReport && reportedEquipment?.length) {
      const byType = new Map<string, number>();
      for (const part of reportedEquipment) byType.set(part.templateId, (byType.get(part.templateId) ?? 0) + part.quantity);
      for (const [id, count] of byType) equipment.set(id, count);
    }
    totals.set(item.id, { personnel: preferReport && reported !== undefined ? reported : known, equipment });
  }
  const reported = root.kind === 'ground'
    ? root.strength.reportedPresent ?? (root.strength.basis === 'Aggregate' ? root.strength.present : undefined) : undefined;
  return { ...totals.get(root.id)!, modeled, modeledEquipment, reported,
    remainder: reported !== undefined && modeled !== undefined ? Math.max(0, reported - modeled) : undefined,
    conflict: reported !== undefined && modeled !== undefined && (modeled > reported ||
      (root.kind === 'ground' && root.strength.coverage === 'Complete' && modeled !== reported)) };
}

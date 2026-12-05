import { fingerprint } from '../hash.js';
import type { Scenario } from '../model.js';
import { resourceCatalog } from '../resources/definitions.js';
import type { MilitaryRecord } from '../military/schema.js';
import { characteristics, researchCharacteristicsFor, type CatalogEntityType } from './dictionary.js';

/**
 * Research inventories: every distinct aircraft type, ship class, ground formation template, equipment type, mobility
 * category, installation and resource in a scenario, generated from the scenario itself. Counts are computed, never
 * hard-coded. Each item proposes a stable catalog ID; research sessions may keep it or define a more exact one and
 * reference the inventory item through `inventoryIds`.
 */
export const inventoryFormat = 'pacific-atlas-research-inventory';
export type InventoryItem = {
  inventoryId: string;
  suggestedCatalogId: string;
  entityType: CatalogEntityType;
  scope: 'Type' | 'Class' | 'Unclassified ship' | 'Formation group' | 'Category' | 'Source description' | 'Site' | 'Profile' | 'Resource';
  name: string;
  aliases: string[];
  factions: string[];
  /** Scenario records that represent this item (templates, profiles, installations or ships). */
  scenarioRecordIds: string[];
  usage: { records: number; quantity?: number; quantityUnit?: string; examples: string[] };
  /** Characteristics already recorded in the scenario, by dictionary key. */
  populated: Record<string, unknown>;
  /** Populated keys that are provisional gameplay values rather than researched facts. */
  provisional: string[];
  context: Record<string, unknown>;
};
export type Inventory = {
  format: typeof inventoryFormat; formatVersion: 1; entityType: CatalogEntityType;
  generatedFrom: { scenarioId: string; scenarioName: string; campaignDate: string; records: number; fingerprint: string };
  requestedCharacteristics: string[];
  items: InventoryItem[];
};

export const slug = (value: string) => value.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/&/g, ' and ').replace(/[^a-z0-9.]+/g, '-').replace(/\.+(?=-|$)/g, '').replace(/^[-.]+|[-.]+$/g, '') || 'unnamed';
const normalizeName = (value: string) => value.normalize('NFKC').replace(/\s+/g, ' ').trim();
const unique = <T>(values: T[]) => [...new Set(values)];
const sortItems = (items: InventoryItem[]) => items.sort((a, b) => a.inventoryId.localeCompare(b.inventoryId));
type Rec<K extends MilitaryRecord['kind']> = Extract<MilitaryRecord, { kind: K }>;
const cellsOf = (record: MilitaryRecord) => ((record.additional.sourceRows as { cells?: Record<string, unknown> }[] | undefined) ?? [])
  .map((row) => row.cells ?? {});

/** Values from a template at the dictionary's target paths. */
function populatedOf(record: MilitaryRecord, type: CatalogEntityType) {
  const out: Record<string, unknown> = {};
  for (const item of characteristics) {
    if (!item.entityTypes.includes(type)) continue;
    const path = item.curve?.target ?? item.target;
    if (!path) continue;
    let value: unknown = record;
    for (const part of path.split('.')) value = value && typeof value === 'object' ? (value as Record<string, unknown>)[part] : undefined;
    if (record.kind === 'ground-template' && path === 'equipment') value = (value as unknown[] | undefined)?.length ? value : undefined;
    if (value !== undefined && value !== '') out[item.key] = value;
  }
  return out;
}
function provisionalOf(record: MilitaryRecord) {
  const keys = new Set<string>();
  if (record.kind === 'aircraft-type') for (const key of record.specs.provisional ?? []) keys.add(key === 'fuelProfile' ? 'fuelConsumptionLitresPerHour' : key);
  const tag = record.additional.gameplay as { specs?: string[]; created?: boolean } | undefined;
  for (const key of tag?.specs ?? []) keys.add(key);
  return [...keys].sort();
}

/** Inventory ID of an individual ship. Stable whether or not the ship has a class, so identifications survive classification. */
export const shipInventoryId = (ship: { name: string; classification?: string }, faction: string) =>
  'inv:ship:' + faction + ':' + slug(ship.name) + (ship.classification ? '-' + slug(ship.classification) : '');
/** Inventory IDs of every ship in a scenario (classified or not), with the duplicate-name suffixes the inventory uses. */
export function shipInventoryIds(records: MilitaryRecord[]) {
  const byId = new Map(records.map((item) => [item.id, item]));
  const factionSlug = (id?: string) => { const f = id ? byId.get(id) : undefined; return slug(f?.kind === 'faction' ? f.name : 'unassigned'); };
  const seen = new Map<string, number>(), out = new Map<string, string[]>();
  for (const ship of records) {
    if (ship.kind !== 'ship') continue;
    let key = shipInventoryId(ship, factionSlug(ship.factionId));
    const n = (seen.get(key) ?? 0) + 1; seen.set(key, n);
    if (n > 1) key += '-' + n;
    out.set(key, [ship.id]);
  }
  return out;
}

export function scenarioFingerprint(s: Pick<Scenario, 'military' | 'mobility'>) {
  return fingerprint({ records: s.military.records.map((item) => [item.id, item.revision]), profiles: s.mobility.profiles.map((item) => [item.id, item.revision]) });
}

/** Generate all research inventories for a scenario. */
export function researchInventories(s: Scenario): Record<CatalogEntityType, Inventory> {
  const records = s.military.records;
  const byId = new Map(records.map((item) => [item.id, item]));
  const factionName = (id?: string) => { const f = id ? byId.get(id) : undefined; return f?.kind === 'faction' ? f.name : undefined; };
  const factionSlug = (id?: string) => slug(factionName(id) ?? 'unassigned');
  const of = <K extends MilitaryRecord['kind']>(kind: K) => records.filter((item): item is Rec<K> => item.kind === kind);
  const generatedFrom = { scenarioId: s.id, scenarioName: s.name, campaignDate: s.campaignDate, records: records.length, fingerprint: scenarioFingerprint(s) };
  const inventory = (entityType: CatalogEntityType, items: InventoryItem[]): Inventory => ({ format: inventoryFormat, formatVersion: 1, entityType,
    generatedFrom, requestedCharacteristics: researchCharacteristicsFor(entityType).map((item) => item.key), items: sortItems(items) });

  // Aircraft: templates merged only when their normalized names are identical (case, spacing and punctuation).
  const squadrons = of('air');
  const aircraftGroups = new Map<string, Rec<'aircraft-type'>[]>();
  for (const type of of('aircraft-type')) { const key = slug(type.name); aircraftGroups.set(key, [...(aircraftGroups.get(key) ?? []), type]); }
  const aircraft = [...aircraftGroups].map(([key, types]): InventoryItem => {
    const ids = new Set(types.map((item) => item.id));
    const users = squadrons.filter((unit) => unit.aircraft.some((row) => ids.has(row.templateId)));
    const quantity = users.reduce((sum, unit) => sum + unit.aircraft.filter((row) => ids.has(row.templateId))
      .reduce((n, row) => n + (row.present ?? row.quantity ?? 0), 0), 0);
    const sourceTexts = unique(users.flatMap((unit) => cellsOf(unit).map((cells) => cells['Aircraft Type']).filter((v): v is string => typeof v === 'string'))).slice(0, 12);
    return { inventoryId: 'inv:aircraft:' + key, suggestedCatalogId: 'aircraft:' + key, entityType: 'aircraft', scope: 'Type',
      name: normalizeName(types[0].name), aliases: unique(types.map((item) => normalizeName(item.name))).slice(1),
      factions: unique(types.map((item) => factionName(item.factionId)).filter((v): v is string => !!v)).sort(),
      scenarioRecordIds: [...ids].sort(), usage: { records: users.length, quantity, quantityUnit: 'aircraft present', examples: users.slice(0, 8).map((item) => item.name) },
      populated: Object.assign({}, ...types.map((item) => populatedOf(item, 'aircraft'))), provisional: unique(types.flatMap(provisionalOf)).sort(),
      context: { sourceDescriptions: sourceTexts, note: types.map((item) => item.additional.explanation).find(Boolean) } };
  });

  // Ship classes, and ships without a class (identification research).
  const ships = of('ship');
  const classIds = new Map<string, number>();
  const shipClasses = of('ship-class').map((item): InventoryItem => {
    const members = ships.filter((ship) => ship.templateId === item.id);
    let key = factionSlug(item.factionId) + ':' + slug(item.name);
    if (classIds.has(key)) key += '-' + slug(item.specs.category ?? 'class');
    classIds.set(key, 1);
    return { inventoryId: 'inv:ship-class:' + key, suggestedCatalogId: 'ship-class:' + key, entityType: 'ship-class', scope: 'Class',
      name: normalizeName(item.name), aliases: [], factions: [factionName(item.factionId) ?? 'Unassigned'], scenarioRecordIds: [item.id],
      usage: { records: members.length, quantity: members.length, quantityUnit: 'ships', examples: members.map((ship) => ship.name) },
      populated: populatedOf(item, 'ship-class'), provisional: provisionalOf(item),
      context: { hullCategory: item.specs.category, shipOverrides: members.filter((ship) => Object.keys(ship.overrides).length).map((ship) => ({ ship: ship.name, overrides: ship.overrides })) } };
  });
  const unclassified = ships.filter((ship) => !ship.templateId || byId.get(ship.templateId)?.kind !== 'ship-class').map((ship): InventoryItem => ({
    inventoryId: shipInventoryId(ship, factionSlug(ship.factionId)),
    suggestedCatalogId: 'ship-class:' + factionSlug(ship.factionId) + ':unidentified', entityType: 'ship-class', scope: 'Unclassified ship',
    name: normalizeName(ship.name), aliases: [], factions: [factionName(ship.factionId) ?? 'Unassigned'], scenarioRecordIds: [ship.id],
    usage: { records: 1, quantity: 1, quantityUnit: 'ships', examples: [ship.name] },
    populated: Object.keys(ship.overrides).length ? { ...ship.overrides } : {}, provisional: [],
    context: { hullCategory: ship.classification, formation: ship.parentId ? byId.get(ship.parentId)?.name : undefined,
      sourceText: cellsOf(ship).map((cells) => cells.Unit).find(Boolean), task: 'Identify the ship class; give the class entry catalogId and list this inventoryId.' } }));
  // Disambiguate duplicate ship names within a faction.
  const seenShips = new Map<string, number>();
  for (const item of unclassified) { const n = (seenShips.get(item.inventoryId) ?? 0) + 1; seenShips.set(item.inventoryId, n); if (n > 1) item.inventoryId += '-' + n; }

  // Ground formations grouped by faction, echelon, role and the source's formation type code.
  const grounds = of('ground');
  const formationGroups = new Map<string, Rec<'ground'>[]>();
  const typeCode = (unit: Rec<'ground'>) => cellsOf(unit).map((cells) => cells.Type).find((v): v is string => typeof v === 'string' && !!v.trim())?.trim();
  for (const unit of grounds) {
    const key = [factionSlug(unit.factionId), slug(unit.echelon ?? 'unspecified'), slug(unit.role ?? 'unspecified'), typeCode(unit) ? slug(typeCode(unit)!) : ''].filter(Boolean).join(':');
    formationGroups.set(key, [...(formationGroups.get(key) ?? []), unit]);
  }
  const stats = (values: number[]) => values.length ? { count: values.length, minimum: Math.min(...values), median: [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)], maximum: Math.max(...values) } : undefined;
  const groundTemplates = of('ground-template');
  const formations = [...formationGroups].map(([key, units]): InventoryItem => {
    const first = units[0];
    const templates = unique(units.map((unit) => unit.templateId).filter((v): v is string => !!v));
    const equipmentTemplates = unique(units.flatMap((unit) => unit.equipment.map((row) => row.templateId)));
    return { inventoryId: 'inv:ground-formation:' + key, suggestedCatalogId: 'ground-formation:' + key, entityType: 'ground-formation', scope: 'Formation group',
      name: [factionName(first.factionId), first.echelon ?? 'Unspecified echelon', first.role ?? '', typeCode(first) ? 'type ' + typeCode(first) : ''].filter(Boolean).join(' · '),
      aliases: [], factions: [factionName(first.factionId) ?? 'Unassigned'], scenarioRecordIds: templates,
      usage: { records: units.length, quantity: units.length, quantityUnit: 'formations', examples: units.slice(0, 10).map((unit) => unit.name) },
      populated: Object.assign({}, ...templates.map((id) => byId.get(id)).filter((t): t is Rec<'ground-template'> => t?.kind === 'ground-template').map((t) => populatedOf(t, 'ground-formation'))),
      provisional: [],
      context: { echelon: first.echelon, role: first.role, sourceTypeCode: typeCode(first),
        reportedAuthorizedPersonnel: stats(units.map((unit) => unit.strength.authorized).filter((v): v is number => v !== undefined)),
        reportedPresentPersonnel: stats(units.map((unit) => unit.strength.present ?? unit.strength.reportedPresent).filter((v): v is number => v !== undefined)),
        equipmentCategories: equipmentTemplates.map((id) => byId.get(id)?.name ?? id) } };
  });
  for (const template of groundTemplates) formations.push({ inventoryId: 'inv:ground-formation:template:' + slug(template.id), suggestedCatalogId: 'ground-formation:' + slug(template.name),
    entityType: 'ground-formation', scope: 'Type', name: template.name, aliases: [], factions: factionName(template.factionId) ? [factionName(template.factionId)!] : [],
    scenarioRecordIds: [template.id], usage: { records: grounds.filter((unit) => unit.templateId === template.id).length, examples: [] },
    populated: populatedOf(template, 'ground-formation'), provisional: template.additional.gameplay ? Object.keys(populatedOf(template, 'ground-formation')) : [],
    context: { gameplayTemplate: !!template.additional.gameplay } });

  // Equipment: category templates and the textual type breakdowns recorded in the source rows.
  const equipmentTypes = of('equipment-type');
  const equipment = equipmentTypes.map((item): InventoryItem => {
    const users = grounds.filter((unit) => unit.equipment.some((row) => row.templateId === item.id));
    const faction = factionName(item.factionId) ?? factionOfPrefix(item.id, records) ?? 'Unassigned';
    return { inventoryId: 'inv:equipment:' + slug(faction) + ':category:' + slug(item.name), suggestedCatalogId: 'equipment:' + slug(faction) + ':category:' + slug(item.name),
      entityType: 'equipment', scope: 'Category', name: item.name, aliases: [], factions: [faction],
      scenarioRecordIds: [item.id], usage: { records: users.length, quantity: users.reduce((n, unit) => n + unit.equipment.filter((row) => row.templateId === item.id).reduce((a, row) => a + row.quantity, 0), 0),
        quantityUnit: item.unit ?? 'items', examples: users.slice(0, 6).map((unit) => unit.name) },
      populated: populatedOf(item, 'equipment'), provisional: [], context: { category: item.category, unit: item.unit, note: item.additional.explanation } };
  });
  const descriptions = new Map<string, InventoryItem>();
  const unparsed: string[] = [];
  for (const unit of grounds) for (const cells of cellsOf(unit)) for (const column of ['Artillery Types', 'Vehicle Types', 'Armor Types'] as const) {
    const textValue = cells[column];
    if (typeof textValue !== 'string' || !textValue.trim()) continue;
    for (const part of textValue.split(/[,;]/).map((v) => v.trim()).filter(Boolean)) {
      const match = /^x?\s*(\d[\d,]*)\s*x?\s+(.*[a-z].*)$/i.exec(part);
      if (!match) { if (/[a-z]/i.test(part)) unparsed.push(part); continue; }
      const description = normalizeName(match[2]);
      const quantity = Number(match[1].replace(/,/g, ''));
      const faction = factionSlug(unit.factionId);
      const key = faction + ':' + slug(column.split(' ')[0]) + ':' + slug(description);
      const item = descriptions.get(key) ?? { inventoryId: 'inv:equipment:' + key, suggestedCatalogId: 'equipment:' + faction + ':' + slug(description),
        entityType: 'equipment', scope: 'Source description', name: description, aliases: [], factions: [factionName(unit.factionId) ?? 'Unassigned'],
        scenarioRecordIds: [], usage: { records: 0, quantity: 0, quantityUnit: 'items', examples: [] }, populated: {}, provisional: [],
        context: { sourceColumn: column, task: 'Identify the exact model where the source allows; otherwise record identification Generic.' } } satisfies InventoryItem;
      if (!item.aliases.includes(description) && item.name !== description) item.aliases.push(description);
      item.usage.records++; item.usage.quantity! += quantity;
      if (item.usage.examples.length < 6) item.usage.examples.push(unit.name);
      descriptions.set(key, item);
    }
  }
  const equipmentInventory = inventory('equipment', [...equipment, ...descriptions.values()]);
  (equipmentInventory as Inventory & { unparsedSourceText?: string[] }).unparsedSourceText = unique(unparsed).sort();

  // Mobility categories: configured profiles. Their values are gameplay rules; research supplies documented evidence.
  const mobility = s.mobility.profiles.map((profile): InventoryItem => ({
    inventoryId: 'inv:mobility-category:' + slug(profile.id), suggestedCatalogId: 'mobility-category:' + slug(profile.id), entityType: 'mobility-category', scope: 'Profile',
    name: profile.name, aliases: [], factions: [], scenarioRecordIds: [profile.id],
    usage: { records: grounds.filter((unit) => unit.mobilityProfileId === profile.id || (unit.templateId && (byId.get(unit.templateId) as Rec<'ground-template'> | undefined)?.mobilityProfileId === profile.id)).length, examples: [] },
    populated: Object.fromEntries(Object.entries({ roadMetersPerHour: profile.roadMetersPerHour, offRoadMetersPerHour: profile.offRoadMetersPerHour,
      dutyCycle: profile.dutyCycle, railwayMetersPerHour: profile.railway.metersPerHour }).filter(([, v]) => v !== undefined)),
    provisional: profile.status === 'Approved' ? [] : ['roadMetersPerHour', 'offRoadMetersPerHour', 'dutyCycle', 'railwayMetersPerHour'].filter((key) => key in profile || key === 'railwayMetersPerHour' && profile.railway.metersPerHour !== undefined),
    context: { status: profile.status, notes: profile.notes } }));

  // Installations: categories and individual sites.
  const installations = of('installation');
  const capabilityTemplates = of('capability-template');
  const categories = unique([...installations.flatMap((item) => item.capabilities.map((cap) => cap.category)), ...capabilityTemplates.map((item) => item.capability.category)]);
  const installationItems: InventoryItem[] = categories.map((category) => {
    const users = installations.filter((item) => item.capabilities.some((cap) => cap.category === category));
    const templates = capabilityTemplates.filter((item) => item.capability.category === category);
    return { inventoryId: 'inv:installation:category:' + slug(category), suggestedCatalogId: 'installation:category:' + slug(category), entityType: 'installation', scope: 'Category',
      name: category, aliases: [], factions: unique(users.map((item) => factionName(item.factionId)).filter((v): v is string => !!v)).sort(),
      scenarioRecordIds: templates.map((item) => item.id), usage: { records: users.length, examples: users.slice(0, 6).map((item) => item.name) },
      populated: Object.assign({}, ...templates.map((item) => populatedOf(item, 'installation'))), provisional: templates.some((item) => item.additional.gameplay) ? ['runwayMeters', 'runwaySurface', 'aircraftCapacity'] : [], context: {} };
  });
  for (const site of installations) {
    const airbase = site.additional.airbase as Record<string, unknown> | undefined;
    const capability = Object.assign({}, ...site.capabilities.map((cap) => ({ ...cap })));
    installationItems.push({ inventoryId: 'inv:installation:' + factionSlug(site.factionId) + ':' + slug(site.name), suggestedCatalogId: 'installation:' + slug(site.name.replace(/ airbase$/i, '')),
      entityType: 'installation', scope: 'Site', name: site.name, aliases: (airbase?.sourceLocationLabels as string[] | undefined) ?? [], factions: [factionName(site.factionId) ?? 'Unassigned'],
      scenarioRecordIds: [site.id], usage: { records: records.filter((item) => 'position' in item && item.position.mode === 'hosted' && item.position.hostId === site.id).length, quantityUnit: 'hosted units', examples: [] },
      populated: Object.fromEntries(Object.entries({ runwayMeters: capability.runwayMeters, runwaySurface: capability.runwaySurface, aircraftCapacity: capability.aircraftCapacity, berths: capability.berths }).filter(([, v]) => v !== undefined)),
      provisional: site.capabilities.some((cap) => cap.templateId?.startsWith('gameplay:')) ? ['runwayMeters', 'runwaySurface', 'aircraftCapacity'] : [],
      context: { coordinates: site.position.coordinates, categories: site.capabilities.map((cap) => cap.category), historicalExistence: airbase?.historicalExistence,
        coordinatePrecision: airbase?.coordinatePrecision, exactSiteVerified: airbase?.exactHistoricalSiteVerified } });
  }

  // Resources and consumption categories.
  const entities = records.filter((item) => 'inventories' in item);
  const resources = resourceCatalog(s.military.settings).map((definition): InventoryItem => {
    const holders = entities.filter((item) => 'inventories' in item && item.inventories.some((row) => row.resourceId === definition.id));
    const ruleUsers = records.filter((item) => 'resourceProfile' in item && item.resourceProfile?.rules.some((rule) => rule.resourceId === definition.id));
    return { inventoryId: 'inv:resource:' + slug(definition.id), suggestedCatalogId: 'resource:' + slug(definition.id), entityType: 'resource', scope: 'Resource',
      name: definition.name, aliases: [], factions: [], scenarioRecordIds: [definition.id],
      usage: { records: holders.length + ruleUsers.length, examples: ruleUsers.slice(0, 6).map((item) => item.name) }, populated: { unit: definition.unit, category: definition.category },
      provisional: [], context: { consumptionRules: ruleUsers.length, holders: holders.length, builtIn: !!definition.builtIn } };
  });
  const animals = grounds.filter((unit) => unit.equipment.some((row) => /animal/i.test(byId.get(row.templateId)?.name ?? '')));
  if (animals.length) resources.push({ inventoryId: 'inv:resource:forage', suggestedCatalogId: 'resource:forage', entityType: 'resource', scope: 'Resource', name: 'Forage (transport animals)',
    aliases: [], factions: unique(animals.map((unit) => factionName(unit.factionId)).filter((v): v is string => !!v)), scenarioRecordIds: [],
    usage: { records: animals.length, examples: animals.slice(0, 6).map((unit) => unit.name) }, populated: {}, provisional: [],
    context: { note: 'No forage resource is defined yet; transport animals are recorded on formations.' } });

  return {
    aircraft: inventory('aircraft', aircraft), 'ship-class': inventory('ship-class', [...shipClasses, ...unclassified]),
    'ground-formation': inventory('ground-formation', formations), equipment: equipmentInventory,
    'mobility-category': inventory('mobility-category', mobility), installation: inventory('installation', installationItems),
    resource: inventory('resource', resources),
  };
}
function factionOfPrefix(id: string, records: MilitaryRecord[]) {
  const prefix = id.split(':')[0];
  const faction = records.find((item) => item.kind === 'faction' && item.id.split(':')[0] === prefix);
  return faction?.name;
}

import { catalogEntityTypes, characteristics, dictionaryRevision, characteristicsFor, entityTypeLabels, requiredForType, targetOf, type CatalogEntityType, type Characteristic } from './dictionary.js';
import type { Inventory } from './inventory.js';
import { confidenceLevels, csvColumns, identificationStatuses, researchFormat, researchFormatVersion, sourceKinds, valueStatuses } from './research.js';

/** Human-readable research specification, generated from the dictionary and the scenario's inventories. */
const unitText = (item: Characteristic) => item.unit ? [item.unit, ...Object.keys(item.units ?? {}).filter((u) => u !== item.unit)].join(', ') : '—';
const range = (item: Characteristic) => item.enum ? 'One of: ' + item.enum.join(', ')
  : item.minimum !== undefined || item.maximum !== undefined ? (item.minimum ?? '−∞') + ' to ' + (item.maximum ?? '∞') + (item.unit ? ' ' + item.unit : '')
  : item.type === 'date' ? 'YYYY-MM-DD' : item.type === 'boolean' ? 'true or false' : 'Non-empty text';
const required = (item: Characteristic, type?: CatalogEntityType) => { const uses = requiredForType(item, type);
  return uses.length ? 'Required for ' + uses.join(', ').toLowerCase() : 'Optional'; };
const cell = (value: string) => value.replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function characteristicTable(items: Characteristic[], type?: CatalogEntityType) {
  const rows = items.map((item) => '| `' + item.key + '` | ' + cell(item.meaning) + ' | ' + item.type + ' | ' + unitText(item) + ' | ' + required(item, type) + ' | ' +
    cell(range(item)) + ' | ' + item.entityTypes.join(', ') + ' | ' + (item.simulation ? 'Yes' + (item.target || item.curve ? ' (`' + (item.curve?.target ?? item.target) + '`)' : '') : 'No — evidence only') + ' | ' +
    'valueStatus `Unknown`, value `null`' + ' | ' + item.nature + ' |');
  return ['| Field | Meaning | Type | Unit (accepted) | Required | Valid range | Entity types | Used by simulation | Unknown | Nature |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |', ...rows].join('\n');
}

function inventorySummary(inventories: Record<CatalogEntityType, Inventory>) {
  const rows = catalogEntityTypes.map((type) => {
    const inv = inventories[type], scopes: Record<string, number> = {};
    for (const item of inv.items) scopes[item.scope] = (scopes[item.scope] ?? 0) + 1;
    return '| ' + entityTypeLabels[type] + ' | `inventories/' + type + '.json` | ' + inv.items.length + ' | ' + Object.entries(scopes).map(([k, v]) => v + ' ' + k.toLowerCase()).join(', ') + ' |';
  });
  return ['| Entity type | Inventory | Items | Breakdown |', '| --- | --- | --- | --- |', ...rows].join('\n');
}

const typeGuidance: Record<CatalogEntityType, string> = {
  aircraft: 'Identify the exact type and variant in service with each listed faction on the campaign date. Where the source name is generic ("Misc. Aircraft") or plural ("Bristol Blenheim IVs"), record identification `Generic` or `Probable` and explain. Give separate entries for distinct variants and link them with `variantOf`. Never derive combat radius from range: report it as `Unknown` when no documented radius exists. `fuelCapacityLitres` is internal fuel only. External tanks use `externalFuelCapacityLitres` (the tanks alone), `externalFuelRangeKm` and `externalFuelCombatRadiusKm` (absolute distances with the tanks, not increments), each with `conditions.externalFuel` naming the tank configuration; give one observation per configuration. `passengerCapacity` (excluding crew), `cargoCapacityKg` and `payloadKg` are separate figures: never combine or derive one from another. Reconnaissance types use the standard range and combat radius. Runway requirements are not requested for aircraft. Fuel consumption is a curve: one `fuelConsumptionLitresPerHour` observation per documented speed with `conditions.speedKnots`.',
  'ship-class': 'Items with scope `Class` are classes already used by the scenario. Items with scope `Unclassified ship` are individual ships without a class: identify the class of each ship, give that class an entry, and list the ship inventory IDs in the entry\'s `inventoryIds`. Fuel consumption is a curve: one `fuelConsumptionTonnesPerHour` observation per documented speed. Endurance figures (`enduranceNmi` at a speed) are kept as evidence. `standardTonnes` is the historical standard displacement (fully equipped, without fuel and reserve feed water); full load displacement is no longer requested. Fuel type is no longer requested: naval propulsion uses one unified fuel resource. Report `aircraftCapacity` (conventional aircraft) and `seaplaneCapacity` separately; seaplanes do not make a ship `carrierCapable`. `fuelCapacityTonnes` is propulsion fuel, `tankerCapacityTonnes` is transferable fuel cargo and `aviationFuelCapacityLitres` is fuel for embarked aircraft: never combine them. `cargoTonnes` (mass) and `cargoVolumeM3` (volume) are independent. `troopCapacity` excludes the crew. `commissioningDate` for a class is the commissioning date of its first vessel; give individual ship dates only in notes or as separate ship research. All capacities describe the design, never the load carried on the campaign date.',
  'ground-formation': 'Items are groups of formations with the same faction, echelon, role and source type code (for Japan, the "Type" column of the source sheet). Define one entry per documented table of organization that applies, and list the groups it covers in `inventoryIds`. Authorized equipment uses one `authorizedEquipment` observation per equipment type with `conditions.equipmentId` naming an equipment entry. Do not adjust reported unit strengths: they are scenario data.',
  equipment: 'Items with scope `Source description` are the textual breakdowns in the order of battle ("x36 75mm Guns"). Identify the exact model where the source context allows and define one entry per model (for example `equipment:type-38-75mm-field-gun`), listing every description it identifies in `inventoryIds`. Spelling variants are listed separately on purpose and must be matched explicitly. Category items (Artillery, Armor, Vehicles, Animals) are aggregates and need no characteristics.',
  'mobility-category': 'Mobility profile values are gameplay rules and are not requested. Supply documented march and convoy performance for each category (`roadMarchKmPerDay`, `roadSpeedKmh`, `offRoadSpeedKmh`) with conditions such as season, road class and formation size.',
  installation: 'Items with scope `Site` are individual installations. Confirm the historical site in `identification` and report runway length, width and surface at the campaign date. Aircraft capacity is optional. Launch and recovery rates are gameplay rules and are not requested.',
  resource: 'Report documented consumption evidence only: daily ration and supply requirements per person, forage per animal, liquid fuel density, and daily formation requirements with the formation and activity in conditions. Consumption rules used by the simulation are gameplay rules configured later from this evidence.',
};

export function researchSpecification(inventories: Record<CatalogEntityType, Inventory>) {
  const from = Object.values(inventories)[0].generatedFrom;
  const gameplay = characteristics.filter((item) => item.nature === 'Gameplay rule');
  const retired = characteristics.filter((item) => item.retired);
  return `# Military characteristics research specification

Generated from scenario **${from.scenarioName}** (\`${from.scenarioId}\`, campaign date ${from.campaignDate.slice(0, 10)}, ${from.records} military records, fingerprint \`${from.fingerprint}\`, characteristic dictionary revision ${dictionaryRevision}). Do not edit by hand: regenerate with \`pnpm research:pack\`.

## Purpose

Separate research sessions supply historical characteristics for the military types used by Pacific Atlas. The application imports the results into a versioned reference catalog and administrators apply them to scenarios. The software does not need every value: return only what the sources support.

## Rules for research sessions

1. Work from one inventory file. Each item names an existing scenario type, class, group or site, with a stable \`inventoryId\` and a suggested \`catalogId\`.
2. Return one dataset file in the \`${researchFormat}\` format, version ${researchFormatVersion}, with \`"dictionaryRevision": ${dictionaryRevision}\`, as JSON (\`schemas/research-dataset.v1.schema.json\`) or as CSV observation rows (\`examples/observations.example.csv\`) plus a source table (\`examples/sources.example.csv\`).
3. Keep the suggested \`catalogId\` when the item is one exact type. Define a more exact ID when it is not, and list the inventory items it identifies in \`inventoryIds\`. Catalog IDs are lowercase segments separated by colons and start with the entity type, for example \`aircraft:ki-43-i\`.
4. Never merge distinct variants or classes because their names are similar. Use a separate entry with \`variantOf\`.
5. Every value is an observation with a \`valueStatus\`: ${valueStatuses.map((v) => '`' + v + '`').join(', ')}. Unknown values use \`"valueStatus": "Unknown"\` and \`"value": null\`. Never write 0 for an unknown value. Omit characteristics you did not research.
6. \`Reported\` values cite at least one source by ID. \`Estimate\` values explain their basis in \`note\`. Confidence is one of ${confidenceLevels.map((v) => '`' + v + '`').join(', ')}.
7. When sources disagree, give one observation per source. Do not average them. The administrator chooses during import.
8. Give the unit for every numeric value. Accepted units are listed below; values are converted to the canonical unit on import and the original is preserved.
9. State operating conditions (speed, altitude, load, external tank configuration) in \`conditions\` and the period a value applies to in \`applicableFrom\` and \`applicableTo\`. Give one observation per external tank configuration, payload or measurement condition; never merge them.
10. Identification status is one of ${identificationStatuses.map((v) => '`' + v + '`').join(', ')}. Source kinds are ${sourceKinds.map((v) => '`' + v + '`').join(', ')}.
11. Do not supply gameplay rules (listed at the end). They are configured by the project owner.
12. Add notes explaining limitations of the evidence. Observations that are not simulation parameters are still preserved as evidence.

## Inventories

${inventorySummary(inventories)}

Each inventory item lists the factions that use it, the scenario records it represents, usage counts and examples, the characteristics already populated in the scenario, and which of those are provisional gameplay values. Provisional values are not historical and may be replaced.

## Characteristics by entity type

${catalogEntityTypes.map((type) => `### ${entityTypeLabels[type]} (\`${type}\`)

Applied to scenario template kind: ${targetOf[type] ? '`' + targetOf[type] + '`' : 'reference only (evidence for gameplay configuration)'}.

${typeGuidance[type]}

${characteristicTable(characteristicsFor(type).filter((item) => item.research), type)}
`).join('\n')}
## Gameplay rules (not requested from research)

${characteristicTable(gameplay)}

## Retired characteristics (not requested)

${retired.map((item) => '- `' + item.key + '`: ' + item.meaning).join('\n')}

The importer still accepts observations of retired characteristics, with a warning, and keeps them as archival evidence. They are never applied to scenarios.

## Record format

A dataset holds \`sources\` and \`entries\`. Each entry has \`catalogId\`, \`entityType\`, \`name\`, optional \`variant\`, \`variantOf\`, \`nationality\`, \`aliases\`, \`inventoryIds\`, \`identification\`, \`observations\` and \`notes\`. Each observation has \`characteristic\`, \`value\`, \`unit\`, \`valueStatus\`, optional \`minimum\` and \`maximum\`, \`conditions\`, \`applicableFrom\`, \`applicableTo\`, \`sourceIds\`, \`confidence\` and \`note\`.

CSV columns: ${csvColumns.map((c) => '`' + c + '`').join(', ')}. Lists use semicolons. An empty \`value\` cell is null.

See \`examples/\` for complete fictional examples. The values in the examples are invented and must not be used.
`;
}

/** A short brief for one research session, to accompany one inventory file. */
export function researchBrief(type: CatalogEntityType, inventory: Inventory) {
  return `# Research brief: ${entityTypeLabels[type].toLowerCase()}

You will receive \`inventories/${type}.json\` (${inventory.items.length} items, generated from \`${inventory.generatedFrom.scenarioId}\`, fingerprint \`${inventory.generatedFrom.fingerprint}\`) and the research specification.

${typeGuidance[type]}

Return one JSON file in the \`${researchFormat}\` format, version ${researchFormatVersion}, with \`entityType\` \`${type}\` on every entry, or CSV rows using the columns in the specification. Set \`inventoryVersion\` to \`${inventory.generatedFrom.fingerprint}\` and \`dictionaryRevision\` to ${dictionaryRevision}.

Requested characteristics: ${inventory.requestedCharacteristics.map((k) => '`' + k + '`').join(', ')}.

Unknown values: \`"valueStatus": "Unknown", "value": null\`. Never use 0 for unknown. Cite sources for every reported value and give one observation per source when sources disagree. Large inventories can be split across several datasets with distinct \`datasetId\` values.
`;
}

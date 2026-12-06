# Research brief: equipment type

You will receive `inventories/equipment.json` (184 items, generated from `japan-oob-1941-12-08`, fingerprint `2tw8-hnytc`) and the research specification.

Items with scope `Source description` are the textual breakdowns in the order of battle ("x36 75mm Guns"). Identify the exact model where the source context allows and define one entry per model (for example `equipment:type-38-75mm-field-gun`), listing every description it identifies in `inventoryIds`. Spelling variants are listed separately on purpose and must be matched explicitly. Category items (Artillery, Armor, Vehicles, Animals) are aggregates and need no characteristics.

Return one JSON file in the `pacific-atlas-research` format, version 1, with `entityType` `equipment` on every entry, or CSV rows using the columns in the specification. Set `inventoryVersion` to `2tw8-hnytc` and `dictionaryRevision` to 3.

Requested characteristics: `category`, `roadSpeedKmh`, `offRoadSpeedKmh`, `massKg`, `calibreMm`, `equipmentCrew`, `traction`, `vehicleFuelLitresPer100Km`, `vehicleFuelCapacityLitres`, `vehicleRangeKm`.

Unknown values: `"valueStatus": "Unknown", "value": null`. Never use 0 for unknown. Cite sources for every reported value and give one observation per source when sources disagree. Large inventories can be split across several datasets with distinct `datasetId` values.

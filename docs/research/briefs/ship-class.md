# Research brief: ship class

You will receive `inventories/ship-class.json` (159 items, generated from `japan-oob-1941-12-08`, fingerprint `2tw8-hnytc`) and the research specification.

Items with scope `Class` are classes already used by the scenario. Items with scope `Unclassified ship` are individual ships without a class: identify the class of each ship, give that class an entry, and list the ship inventory IDs in the entry's `inventoryIds`. Fuel consumption is a curve: one `fuelConsumptionTonnesPerHour` observation per documented speed. Endurance figures (`enduranceNmi` at a speed) are kept as evidence.

Return one JSON file in the `pacific-atlas-research` format, version 1, with `entityType` `ship-class` on every entry, or CSV rows using the columns in the specification. Set `inventoryVersion` to `2tw8-hnytc`.

Requested characteristics: `crew`, `maximumKnots`, `cruisingKnots`, `carrierCapable`, `armamentNotes`, `category`, `standardTonnes`, `fullLoadTonnes`, `fuelType`, `fuelCapacityTonnes`, `enduranceNmi`, `fuelConsumptionTonnesPerHour`, `aircraftCapacity`, `cargoTonnes`, `armor`, `sensors`.

Unknown values: `"valueStatus": "Unknown", "value": null`. Never use 0 for unknown. Cite sources for every reported value and give one observation per source when sources disagree. Large inventories can be split across several datasets with distinct `datasetId` values.

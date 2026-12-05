# Research brief: aircraft type or variant

You will receive `inventories/aircraft.json` (73 items, generated from `japan-oob-1941-12-08`, fingerprint `2tw8-hnytc`) and the research specification.

Identify the exact type and variant in service with each listed faction on the campaign date. Where the source name is generic ("Misc. Aircraft") or plural ("Bristol Blenheim IVs"), record identification `Generic` or `Probable` and explain. Give separate entries for distinct variants and link them with `variantOf`. Never derive combat radius from range: report it as `Unknown` when no documented radius exists. Fuel consumption is a curve: one `fuelConsumptionLitresPerHour` observation per documented speed with `conditions.speedKnots`.

Return one JSON file in the `pacific-atlas-research` format, version 1, with `entityType` `aircraft` on every entry, or CSV rows using the columns in the specification. Set `inventoryVersion` to `2tw8-hnytc`.

Requested characteristics: `manufacturer`, `role`, `crew`, `maximumKnots`, `cruisingKnots`, `ferryKm`, `rangeKm`, `combatRadiusKm`, `enduranceHours`, `payloadKg`, `fuelCapacityLitres`, `fuelConsumptionLitresPerHour`, `minimumRunwayMeters`, `carrierCapable`, `serviceCeilingMeters`, `reconnaissanceRangeKm`, `armamentNotes`, `availableOn`.

Unknown values: `"valueStatus": "Unknown", "value": null`. Never use 0 for unknown. Cite sources for every reported value and give one observation per source when sources disagree. Large inventories can be split across several datasets with distinct `datasetId` values.

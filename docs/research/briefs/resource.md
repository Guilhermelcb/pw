# Research brief: resource and consumption category

You will receive `inventories/resource.json` (5 items, generated from `japan-oob-1941-12-08`, fingerprint `2tw8-hnytc`) and the research specification.

Report documented consumption evidence only: daily ration and supply requirements per person, forage per animal, liquid fuel density, and daily formation requirements with the formation and activity in conditions. Consumption rules used by the simulation are gameplay rules configured later from this evidence.

Return one JSON file in the `pacific-atlas-research` format, version 1, with `entityType` `resource` on every entry, or CSV rows using the columns in the specification. Set `inventoryVersion` to `2tw8-hnytc` and `dictionaryRevision` to 3.

Requested characteristics: `perCapitaKgPerDay`, `perAnimalKgPerDay`, `densityKgPerLitre`, `formationTonnesPerDay`.

Unknown values: `"valueStatus": "Unknown", "value": null`. Never use 0 for unknown. Cite sources for every reported value and give one observation per source when sources disagree. Large inventories can be split across several datasets with distinct `datasetId` values.

# Research brief: installation or installation category

You will receive `inventories/installation.json` (82 items, generated from `japan-oob-1941-12-08`, fingerprint `2tw8-hnytc`) and the research specification.

Items with scope `Site` are individual installations. Confirm the historical site in `identification` and report runway length, width and surface at the campaign date. Aircraft capacity is optional. Launch and recovery rates are gameplay rules and are not requested.

Return one JSON file in the `pacific-atlas-research` format, version 1, with `entityType` `installation` on every entry, or CSV rows using the columns in the specification. Set `inventoryVersion` to `2tw8-hnytc` and `dictionaryRevision` to 4.

Requested characteristics: `aircraftCapacity`, `runwayMeters`, `runwayWidthMeters`, `runwaySurface`, `berths`, `storageTonnes`.

Unknown values: `"valueStatus": "Unknown", "value": null`. Never use 0 for unknown. Cite sources for every reported value and give one observation per source when sources disagree. Large inventories can be split across several datasets with distinct `datasetId` values.

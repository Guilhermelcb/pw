# Research brief: mobility profile category

You will receive `inventories/mobility-category.json` (8 items, generated from `japan-oob-1941-12-08`, fingerprint `2tw8-hnytc`) and the research specification.

Mobility profile values are gameplay rules and are not requested. Supply documented march and convoy performance for each category (`roadMarchKmPerDay`, `roadSpeedKmh`, `offRoadSpeedKmh`) with conditions such as season, road class and formation size.

Return one JSON file in the `pacific-atlas-research` format, version 1, with `entityType` `mobility-category` on every entry, or CSV rows using the columns in the specification. Set `inventoryVersion` to `2tw8-hnytc` and `dictionaryRevision` to 4.

Requested characteristics: `roadMarchKmPerDay`, `roadSpeedKmh`, `offRoadSpeedKmh`.

Unknown values: `"valueStatus": "Unknown", "value": null`. Never use 0 for unknown. Cite sources for every reported value and give one observation per source when sources disagree. Large inventories can be split across several datasets with distinct `datasetId` values.

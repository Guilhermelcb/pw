# Research brief: ground formation template

You will receive `inventories/ground-formation.json` (90 items, generated from `japan-oob-1941-12-08`, fingerprint `2tw8-hnytc`) and the research specification.

Items are groups of formations with the same faction, echelon, role and source type code (for Japan, the "Type" column of the source sheet). Define one entry per documented table of organization that applies, and list the groups it covers in `inventoryIds`. Authorized equipment uses one `authorizedEquipment` observation per equipment type with `conditions.equipmentId` naming an equipment entry. Do not adjust reported unit strengths: they are scenario data.

Return one JSON file in the `pacific-atlas-research` format, version 1, with `entityType` `ground-formation` on every entry, or CSV rows using the columns in the specification. Set `inventoryVersion` to `2tw8-hnytc` and `dictionaryRevision` to 4.

Requested characteristics: `echelon`, `authorizedPersonnel`, `authorizedEquipment`, `roadMarchKmPerDay`, `roadSpeedKmh`, `formationTonnesPerDay`.

Unknown values: `"valueStatus": "Unknown", "value": null`. Never use 0 for unknown. Cite sources for every reported value and give one observation per source when sources disagree. Large inventories can be split across several datasets with distinct `datasetId` values.

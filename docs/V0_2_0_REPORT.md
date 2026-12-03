# Pacific Atlas v0.2.0 technical report

The military system extends the existing geography editor in the current repository. The original Western Pacific geography sandbox remains the starting scenario. The new military sandbox opens as a separate fictional scenario.

## Verification

TypeScript, ESLint, 27 unit tests, 10 Playwright tests and 17 standalone domain checks passed locally. Production and offline builds completed. Vite reported its advisory size warning for the 1.43 MB minified entry bundle (409 KB gzip). The live browser check loaded OpenFreeMap vector tiles and Mapterhorn elevation tiles with HTTP 200 and retained the selected fictional naval formation after changing basemaps. The GitHub Actions workflow retains the Ubuntu 24.04 runner; a hosted run for these local commits remains unverified.

## Implementation

- Dedicated records cover factions, alliances, bilateral relations, commands, ground and naval formations, individual ships, squadrons, modular installations and five template types. Editable fields cover designations, status, strength, equipment, aviation capacity and inventories. More specialized information can accompany these records as documented additional fields.
- Administrative hierarchy, operational attachment, command assignment and physical position have independent references. Independent positions, relative offsets and aviation hosts resolve in the domain. Creation, deletion, detach, reassignment, inventory and coordinate edits participate in the existing undo history. Deleting a host preserves the last resolved position of dependents. In-use templates require reference cleanup before deletion.
- The military workspace has an expandable order of battle, filters, search, pagination, structured forms and template packages. The map uses locally generated symbol images in MapLibre symbol layers. Faction colors, entity marks, echelon codes, status and selected styling use the same system online and offline. The project evaluated the modern APP-6 and MIL-STD formats provided by Milsymbol and chose a compact custom vocabulary suited to the fictional authoring workflow. [Milsymbol documentation](https://github.com/spatialillusions/milsymbol)
- Version 1 files and databases migrate to version 2 with an empty military collection. Version 2 exports bundle stable military relationships, templates and the aircraft capacity policy. The new IndexedDB tables persist individual military records and a small scenario revision record in the same transaction. An ordinary military edit or undo retains the existing geography row.
- Full scenario uploads use the topology checks already used by GIS imports and surface review warnings. Vertex editing now lives in a separate module. Semantic groups put installation and military symbols above geographic overlays, with temporary editing graphics above those symbols. The online fallback distinguishes isolated tile problems from source initialization errors.
- CSV imports support column mapping, numeric multipliers and named references. Structured JSON and template packages support mixed records. A dry run catches duplicates and missing or ambiguous references before one atomic commit. Geographic installation points can be promoted without deleting the originals.

See the [military editor guide](MILITARY_DOMAIN.md) and [version 2 data format](DATA_MODEL.md) for workflows, quantities and data rules.

## Performance

The local run used an Apple M5, Node 24.22.3 and headless Chromium 136.0.7103.25 with networking disabled and a 1400 × 900 viewport. Fixtures contained mixed fictional ships, squadrons, ground formations, naval formations and installations, plus 21 sandbox records. The largest case also contained 10,000 synthetic geographic points and 14 original sandbox features.

| Added entities | Scenario bytes | Bulk military preview in Node | Position resolution | Reposition validation | Single-record write in fake IndexedDB | Scenario export serialization |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 60,842 | 7.3 ms | 0.4 ms | 0.8 ms | 1.1 ms | 0.3 ms |
| 1,000 | 484,857 | 40.9 ms | 1.0 ms | 2.1 ms | 2.2 ms | 1.1 ms |
| 5,000 | 5,107,243 | 166.3 ms | 4.8 ms | 10.9 ms | 9.1 ms | 12.3 ms |

The largest fixture took 1,275 ms to preview through the standalone browser UI, 1,375 ms from confirming through a saved working scenario and first canvas screenshot, and 348 ms to reload to the saved scenario header. Expanding the measured branch took 346 ms. Search and inspector selection took 505 ms. These browser timings include automation and paint overhead. Fake IndexedDB write times describe a synthetic storage workload. Profile representative campaign files before setting any responsiveness targets.

Regenerate the standalone build and run `node tools/benchmark-military.mjs`. Add `--browser` to collect Chromium measurements.

## Scope and follow-up

- Military data tests use fictional records. Import templates and field mappings should be exercised with the team's actual historical source files before campaign authoring.
- CSV handles one record kind per file. Updates to matching existing records are performed through the editor. Import skips can be chosen explicitly. When references are ambiguous the preview asks for IDs.
- The palette uses a compact custom symbol set. Optional names render from zoom 6 and rasterized labels are capped at 250 plus the selected record. Full hierarchy-aware zoom aggregation and richer command visualization are later work.
- Templates travel between scenarios via package export/import. Editable inventories are embedded with their owning entity row. The minimal audit metadata tracks the latest action and a quantity adjustment. A complete transaction log and a shared cross-scenario template catalog can follow when server storage is introduced.
- Map preferences for symbol visibility are session controls. Historical raster sheets continue to require access to the original tile endpoints.
- The next milestone can build deeper formation and operational hierarchy tooling on these records, with representative sources, browser profiling and a dedicated audit trail.

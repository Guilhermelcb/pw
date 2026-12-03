# Pacific Atlas v0.3.0 release report

The local editor adds hierarchical organization, physical formation authoring, semantic zoom and persistent administrative history. Both earlier sandboxes remain available. The new **Formation sandbox** uses fictional records and intentionally includes an inventory discrepancy for review.

## Domain and editor

- Administrative parent, operational attachment, responsible command, physical formation and host relationships resolve independently. The order of battle can show any of the five perspectives. It supports paginated search, breadcrumbs, filtering, atomic batch changes, and three duplication modes. A configurable policy governs unusual organizational links. Integrity errors such as cycles remain hard failures.
- Naval positions use geodesic metre offsets. Geographic offsets are east and north. Local offsets are forward and starboard. Positive values indicate ahead and to the right. Heading increases clockwise from true north. Nested naval records support absolute, inherited or relative heading. Transfers, detachment and recentering can preserve resolved poses. The physical editor supports explicit placement and reusable named layouts with a member preview.
- The map applies thresholds by scenario, domain, kind, organizational level and record. It checks distance and physical identity before hiding subordinates. Spherical anchors for otherwise unpositioned commands remain display-only. Users can expand, collapse, isolate and reset formations. A dedicated selection source preserves inspection of hidden records. Main-source updates compare rendered features and preserve their IDs.
- Ground statistics distinguish directly assigned personnel and equipment from reported aggregates. Complete aircraft composition takes precedence per field, reported totals remain available, and unknown values stay unknown. Inventory totals use compatible units. The `ship-fuel` resource is authoritative for current ship fuel. When inherited source data conflicts, migration keeps the original numbers and flags them for review. Template defaults, class values, overrides and mutable state remain independent.
- The importer applies expected reference types, resolves contextual matches, remaps skipped IDs and previews counts and diagnostics before any write. Updates to existing templates and updates to existing entities use explicit strategies. One validated import is one undoable transaction.

See the [military editor guide](MILITARY_DOMAIN.md) and [version 3 format](DATA_MODEL.md) for operational details.

## Migration and persistence

Version 1 files and database records gain an empty military graph. Version 2 structures retain their stable IDs, relationships, provenance, campaign date, camera and GIS data. Their east/north offsets retain their meaning. Aircraft source quantities remain available. Legacy scalar ship fuel becomes a designated inventory row when compatible or is retained for reconciliation when ambiguous. The test suite exercises legacy geography, fuel migration, position preservation, portability and repository rollback.

IndexedDB stores the journal separately. The same revision-checked transaction updates mutable military rows and appends journal events. The journal tracks real and campaign timestamps, transaction IDs, action categories, record references, changed fields and optional administrator reasons. Deletion preserves prior events, and undo and redo append compensating events. Complete scenario exports include the journal by default and offer an explicit opt-out. Reimport produces a separate local scenario and takes its history with it when included.

## Performance

One local run on Apple M5, macOS arm64, Node 24.22.3 and Chromium 136.0.7103.25. The Node phases loaded the standalone code, used fake IndexedDB where indicated and used deep synthetic hierarchies with nested physical formations. Chromium used a 1400 × 900 headless viewport, software WebGL and real browser IndexedDB with network disabled. The largest fixture also had 10,000 synthetic roads. Values are milliseconds from single runs, rounded to 0.1 ms. Browser timings include Playwright interaction and, where indicated, canvas screenshot capture. They measure elapsed responsiveness under those conditions.

| Node domain operation | 127 records | 1,027 records | 5,027 records |
| --- | ---: | ---: | ---: |
| Build administrative index | 0.1 | 0.4 | 1.1 |
| Find descendants | 0.0 | 0.2 | 0.7 |
| Resolve positions | 0.3 | 1.8 | 5.5 |
| Derive aggregate | 0.2 | 0.6 | 2.2 |
| Plan strategic zoom | 0.4 | 2.2 | 6.7 |
| Plan manual expansion | 0.1 | 1.8 | 6.4 |
| Rotation validation | 0.4 | 2.2 | 8.1 |
| Reposition validation | 0.4 | 2.3 | 9.3 |
| Reassign 50 records | 1.3 | 3.9 | 9.6 |
| Validate v2-tagged scenario | 3.0 | 29.0 | 216.4 |
| Preview military bulk import | 6.1 | 55.1 | 217.4 |
| Serialize complete export | 0.2 | 2.0 | 16.9 |

The v2-tagged benchmark measures parsing and validation of the large fixture. The legacy migration tests separately use older data with east/north positions and scalar fuel.

| Persistence or browser operation | 127 records | 1,027 records | 5,027 records |
| --- | ---: | ---: | ---: |
| Fake IndexedDB first save | 13.7 | 259.8 | 3,062.6 |
| Fake IndexedDB one-record save | 0.6 | 1.8 | 4.7 |
| Fake IndexedDB 50 updates and journal append | 7.1 | 57.3 | 201.1 |
| Chromium file preview | 461.2 | 251.0 | 996.1 |
| Chromium import, save and capture canvas | 1,378.8 | 1,280.7 | 1,576.1 |
| Chromium reload | 173.6 | 173.1 | 421.4 |
| Chromium expand hierarchy | 104.3 | 610.6 | 795.3 |
| Chromium search and inspect | 363.4 | 115.4 | 134.3 |
| Chromium zoom and capture canvas | 901.8 | 926.9 | 1,167.4 |

The largest export was 5.63 MB. Bulk saves, hierarchy expansion and import preview have the most visible latency in this run. The zoom benchmark records elapsed time through one canvas capture.

```sh
pnpm build:offline
node tools/benchmark-military.mjs --formations --browser
```

## Validation

- TypeScript, ESLint, 36 unit tests and 17 standalone tests passed locally. The production build and offline standalone build succeeded. Vite reported a 1.48 MB minified JavaScript chunk, about 424 KB gzip.
- All 13 Chromium tests passed. The deterministic browser suite covers GIS imports and editing, historical raster and basemap changes, scenario recovery, military authoring and imports, hierarchy and batch changes, formation pose edits, journal reload and portable export. It uses fixture providers for external services.
- Hosted **Editor checks** passed on the previous [v0.2.0 baseline](https://github.com/Guilhermelcb/pw/actions/runs/47185348618), commit `3e768df9e8fabba03fa695b894d61b570ea8e43b`. The local v0.3.0 commits have no matching hosted run yet.

## Limits and next milestone

- Drag-and-drop organization is deferred. Explicit relationship selectors and confirmed batches provide the authoring workflow. Advanced configuration for display thresholds, hierarchy rules, resource conversions and layouts uses validated JSON fields.
- The marine formation editor uses the main map and numeric offsets. A dedicated inset and ground extent overlays remain future improvements. Symbol categories use built-in icon families with configurable record classifications. Full military GeoJSON replacement is still used when the rendered collection changes.
- The journal is local, uses a local administrator identity, and paginates loaded events. The heaviest event details are available in complete scenario exports. Very long histories would benefit from database-backed paging. No team historical order-of-battle dataset was validated in this run.
- The next milestone is manually plotted draft routes. The read-only movement-subject query identifies independent subjects, attachments and hosted followers, and resolves relevant inherited characteristics. Future route editing can use that query with explicit detachment where applicable. Route execution, speed rules, consumption and time progression belong to later milestones.

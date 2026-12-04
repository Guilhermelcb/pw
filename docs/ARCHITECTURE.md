# Architecture

React subscribes to a Zustand vanilla store. Completed commands record undo snapshots and queue persistence. Targeted layer and feature edits validate the changed record and share unrelated objects with earlier snapshots. Bulk changes and portable documents still use whole-scenario validation. Opacity previews update the map while the slider moves and save one committed change at the end of a gesture.

`LocalRepository` implements `ScenarioRepository` over IndexedDB. Transactions compare the last known modification timestamp so an older tab cannot overwrite a newer save. The save queue keeps the working copy available after a failure. A later edit or explicit retry can recover from a transient error. Conflicts require reopening the saved copy or exporting the working copy. Navigation that would discard failed edits asks first.

The basemap and elevation providers are browser preferences. Editable geography and registered historical imagery live in the scenario. The renderer uses stable MapLibre sources, updates individual sources or layer properties, and redraws overlays after a style loads. Temporary drawing and measurement graphics use a separate source. Historical sheets render above reference relief and below editable geography. Within each category, the user can raise or lower layers.

`packages/domain/military` owns military schemas, reference validation, commands, position resolution and imports. A discriminated record identifies each faction, command, unit or template. The organization index exposes administrative, operational, command, physical and hosted relationships. A separate pose resolver composes physical positions and headings. The statistics module derives strength and compatible inventory quantities from the current records.

Military state has separate compound-key IndexedDB rows. One transaction updates edited rows and the scenario revision and appends the administrative event. Undo and redo append compensating changes. The journal supplements the mutable authoritative records. The geography, military, movement-order and journal tables assemble into the portable scenario at export.

The military renderer derives symbols from resolved poses, hierarchy, zoom policy and local display controls. The selection overlay has a dedicated MapLibre source. The main source uses stable record IDs and compares rendered properties before submitting a replacement collection. Geographic vertex controls live in a separate hook. Analytical terrain samples dataset revisions independently of either renderer.

`packages/domain/movement` owns order schema, geodesic metrics, physical subject descriptors, infrastructure indexing, snap candidates, trace capture and structural validation. The route editor submits completed changes through the store. The repository writes order rows and journal entries in the same revision-checked transaction and keeps geography shared on route-only edits. MapLibre route sources derive from committed orders and the in-memory edit. Style restoration reinstalls them alongside military symbols and GIS overlays.

`packages/terrain-data` holds analytical providers: a PAAT raster decoder, `RasterTileProvider` with a bounded LRU tile cache, a coarse vector land/water provider, generated fixtures and a provider catalog. It has no React or MapLibre dependency. `packages/domain/terrain` owns the terrain schema and taxonomy, the correction spatial index and precedence, point and batch sampling, route assessment and dependency fingerprints. `packages/domain/mobility` evaluates ground profiles, formation speed, transitions and naval speed. `packages/domain/movement/execution.ts` owns readiness, previews, commits, pause and resume, assumptions and reconciliation as pure functions over the scenario. The store calls them and persists the result through the repository. The UI never edits IndexedDB.

The web app resolves the scenario's dataset manifests into providers (`apps/web/src/terrain/environment.ts`). It loads tiles for the bounds a request needs, such as the current view for the analytical grid or a route's bounds before an assessment. The analytical grid, traversed route and preview overlays are derived MapLibre sources that are redrawn after style changes. They never feed back into analysis. See [terrain analytics](TERRAIN_ANALYTICS.md) and [movement execution](MOVEMENT_EXECUTION.md).

## Geographical validation in v0.6.1

Crossing inference is a derived index over authored transportation and effective hydrography. Raw candidates are cached by transportation geometry, component, hydrography indexes and configured width. Registered crossing points reuse the scenario feature model and dated infrastructure-condition table. Regional discovery processes candidates in short batches. Route assessment depends on exact associations. Changing a registered point or campaign condition updates the applicable gate while retaining the original source information.

The analytical vector provider serves detailed modern shoreline and the existing coarse surface fallback. Continuous cuts and historical correction precedence apply across both. The standalone bundle embeds the Singapore–Johor package and its notices.

Movement execution uses one reservation validator at domain, store and repository boundaries. Committed rail state and scoped approval records are additive schema v5 fields. The existing IndexedDB tables, scenario branch IDs and portable exports carry them through the normal workflows.

## Shared campaigns in v0.8.0

`apps/server` is an optional Fastify backend for centrally managed campaigns. It stores the portable scenario as PostgreSQL rows, one per record, runs every change through the same domain functions as the local store, and streams committed row changes to browsers with Server-Sent Events. `packages/shared-campaign` holds the protocol and the row mapping used on both sides. Local mode, IndexedDB and the standalone build do not depend on it. See [shared campaigns](MULTIPLAYER.md) and [deployment](DEPLOYMENT.md).

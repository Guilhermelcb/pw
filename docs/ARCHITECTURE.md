# Architecture

React subscribes to a Zustand vanilla store. Completed commands record undo snapshots and queue persistence. Targeted layer and feature edits validate the changed record and share unrelated objects with earlier snapshots. Bulk changes and portable documents still use whole-scenario validation. Opacity previews update the map while the slider moves and save one committed change at the end of a gesture.

`LocalRepository` implements `ScenarioRepository` over IndexedDB. Transactions compare the last known modification timestamp so an older tab cannot overwrite a newer save. The save queue keeps the working copy available after a failure. A later edit or explicit retry can recover from a transient error. Conflicts require reopening the saved copy or exporting the working copy. Navigation that would discard failed edits asks first.

The basemap and elevation providers are browser preferences. Editable geography and registered historical imagery live in the scenario. The renderer uses stable MapLibre sources, updates individual sources or layer properties, and redraws overlays after a style loads. Temporary drawing and measurement graphics use a separate source. Historical sheets render above reference relief and below editable geography. Within each category, the user can raise or lower layers.

`packages/domain/military` owns military schemas, reference validation, commands, position resolution and imports. A discriminated record identifies each faction, command, unit or template. The organization index exposes administrative, operational, command, physical and hosted relationships. A separate pose resolver composes physical positions and headings. The statistics module derives strength and compatible inventory quantities from the current records.

Military state has separate compound-key IndexedDB rows. One transaction updates edited rows and the scenario revision and appends the administrative event. Undo and redo append compensating changes. The journal supplements the mutable authoritative records. The geography, military, and journal tables assemble into the portable scenario at export.

The military renderer derives symbols from resolved poses, hierarchy, zoom policy and local display controls. The selection overlay has a dedicated MapLibre source. The main source uses stable record IDs and compares rendered properties before submitting a replacement collection. Geographic vertex controls live in a separate hook. Future analytical terrain can sample a dataset revision independently of either renderer.

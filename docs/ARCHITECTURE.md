# Architecture

React subscribes to a Zustand vanilla store. Completed commands record undo snapshots and queue persistence. Targeted layer and feature edits validate the changed record and share unrelated objects with earlier snapshots. Bulk changes and portable documents still use whole-scenario validation. Opacity previews update the map while the slider moves and save one committed change at the end of a gesture.

`LocalRepository` implements `ScenarioRepository` over IndexedDB. Transactions compare the last known modification timestamp so an older tab cannot overwrite a newer save. The save queue keeps the working copy available after a failure. A later edit or explicit retry can recover from a transient error. Conflicts require reopening the saved copy or exporting the working copy. Navigation that would discard failed edits asks first.

The basemap and elevation providers are browser preferences. Editable geography and registered historical imagery live in the scenario. The renderer uses stable MapLibre sources, updates individual sources or layer properties, and redraws overlays after a style loads. Temporary drawing and measurement graphics use a separate source. Historical sheets render above reference relief and below editable geography. Within each category, the user can raise or lower layers.

`packages/domain/military` owns military schemas, reference validation, commands, position resolution and imports. A discriminated record identifies each faction, command, unit or template. Military state has separate compound-key IndexedDB rows. One transaction updates edited rows and the scenario revision. This lets a military edit and its undo avoid rewriting geography. The existing geography row stays compatible with older saves and is upgraded on read. The military and geography tables assemble into one versioned portable scenario at export.

The military renderer derives symbols from authoritative records and resolves physical links outside MapLibre. Placement, filters and expansion state belong to the interface. Geographic vertex controls live in a separate hook. Future analytical terrain can sample a dataset revision independently of either renderer.

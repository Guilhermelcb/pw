# Movement orders

## Plot and review a route

Open **Movement sandbox** from the scenario menu for a fictional road and railway junction, a physically grouped division, an aggregate-only division, carrier-hosted aircraft and a Date Line crossing. An archived railway route deliberately needs review.

1. Select an independent ground or naval record and choose **Plan movement**. You can also choose a subject from **Movement orders** in the header.
2. Click the main map to add waypoints. Choose the mode for new legs before plotting. To use a future start, choose **Planned departure** and edit or place the first waypoint.
3. Select a waypoint to locate it and edit its coordinates or label. Drag a handle to adjust its position. Select a leg to change mode, insert a waypoint or preview a trace. **Pause map plotting** leaves the preview visible while you inspect the map.
4. Review distance, physical participation and validation. **Save draft** saves incomplete plans. **Mark ready** performs validation and records the planning snapshot. **Discard route edit** returns to the saved version. Undo and redo operate on completed changes.
5. Open an order from **Movement orders** or select its map line. Compare alternatives by distance, reopen a draft, copy the geometry to a compatible subject, cancel an order, or export it. Route layers can be filtered independently.

## Physical participants and origin

An independently positioned ground formation, ship or naval formation can receive an order. Physical descendants participate through their movement root. Hosted squadrons are passive passengers, and independently positioned organizational descendants stay outside the movement group. The participant snapshot includes the planned root, resolved headings, attachment state and relevant template revisions. Unknown characteristics stay unset.

The first waypoint must match the planned origin. Starting at the current location stores the original resolved coordinate. A future departure is explicit and requires a note before preparation. If the current subject moves, use **Rebase origin** to change the first waypoint or choose a future origin and **Refresh participants**. Rebasing can clear the affected trace so the source relationship can be confirmed again.

## Snap and trace

Snapping searches eligible, visible scenario features. Roads, railways, rivers, sea lanes, junctions, installations and existing waypoints can be toggled separately. Hold Shift to bypass snapping. Use **Next nearby candidate** with the mouse over the desired map area on the next move to select between close candidates. Set a screen tolerance and, optionally, a maximum ground distance.

To trace an existing line, snap the leg endpoints to the same component or use a shared junction. Choose its transportation mode and **Preview infrastructure trace**. The captured section includes intermediate vertices and can be traversed in either direction. Continue over several chosen lines by adding a waypoint and leg for each continuation. At a shared junction the endpoint must be within 1 m of the selected component. For a larger gap, author a distinct free-plot connection or correct the source geometry.

The index uses fixed geographic cells and includes separate entries for long segments that span many cells. Each reference tracks feature ID, component index, segment, fraction and a fingerprint of the component coordinates and category. Component indices are stable while the source geometry is unchanged. Replacing or reordering components may require retracing. Routes retain the captured geometry. Imported GIS features with different IDs must be snapped or traced again. Online map tiles supply visual reference. Scenario vector features supply infrastructure, and a feature marked `referenceOnly` is ineligible.

## Lifecycle and validation

**Draft** can contain structural errors. **Ready** is a local validated plan. Overlapping Ready plans for the same physical participants require cancellation or revision of one plan before preparing the other. Draft alternatives can coexist. **Cancelled** plans are retained for review and hidden by default on the map.

A stored Ready order is displayed as **Requires review** while its dependencies or apply-time validation are out of date. The captured coordinates remain available. Use the inspector to review changed subjects and sources or to retrace. Validation distinguishes blocking data issues, date and closure warnings, and unavailable terrain evidence. An acknowledgement is required for a planned departure or source availability warning. It is condition-specific: it records the diagnostic code, its target, a fingerprint of the condition, the reason, the actor and the time. When the condition changes, the acknowledgement is shown as stale and no longer authorizes. Free-text notes from v0.4 are kept but never authorize. Integrity errors cannot be acknowledged. Requested departure is recorded in UTC and used for source availability review where dates exist.

The order domain supports geodesic length, distance by mode, direct displacement, interpolation, bearing, active leg and remaining distance. Local authoring leaves military positions, inventories, campaign time and heading unchanged.

## Storage and exchange

Scenario version 5 embeds orders, mode definitions and branch provenance in complete exports. IndexedDB writes a changed order record and its journal event in the same checked transaction. The editor keeps temporary route edits in memory. Existing versions 1, 2 and 3 open with an empty order collection.

Terrain assessment and execution of Ready orders are described in [terrain analytics](TERRAIN_ANALYTICS.md) and [movement execution](MOVEMENT_EXECUTION.md). Route boundaries are exact: at a boundary the preceding leg is complete and the following leg is active. Zero-length legs are never active. Participant conflicts compare the physical group recomputed from current records with the stored snapshot, so a later reorganization cannot hide an overlap.

A duplicate or import creates a new local scenario and records the parent ID, source revision and a branch event. Inherited events retain their original identity and scenario ID. Branches store their own current order records. Older histories without branch metadata remain readable.

Use **Export route GeoJSON** for GIS inspection. It splits Date Line crossings into canonical parts. **Export order JSON** preserves planning fields and dependency references. Use complete scenario export and import when moving a plan between editor instances so its GIS and military dependencies travel together.

## Scheduling a departure

A Ready order can be scheduled from its **Execution** section for a departure time at or after its subject's current campaign time. A regional campaign advance starts it at that time. See [Regional campaign clocks](CAMPAIGN_CLOCKS.md#scheduled-departures).

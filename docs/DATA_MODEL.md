# Version 6 scenario JSON

A complete export carries `schemaVersion: 6`, geography, camera and campaign date, regional campaign clocks, military records and settings, and the administrative `journal`. The military collection includes templates and references by stable ID. **Include administrative journal** is enabled by default and can be cleared before export. Import creates a separate local scenario and assigns its journal entries to that scenario. A new branch event identifies the source revision. Inherited entries retain their original scenario IDs. Imports open their own history.

Version 1 documents are upgraded on read. The migration preserves identifiers, layer order, geography, arbitrary properties, external raster references, camera and campaign date, and initializes an empty military collection. Version 2 upgrades preserve military IDs, links, templates, sources, inventory, and legacy east/north positions in the `geographic` frame. Existing aircraft rows and reported totals retain their original values. Former ship fuel is migrated as described in the [military editor guide](MILITARY_DOMAIN.md). Earlier documents start with an empty journal. Version 3 upgrades retain the journal and settings. Earlier formats initialize the movement collection as empty. Complete file import validates military integrity and checks geometry topology before writing. Missing or changed route dependencies are shown as review diagnostics so a planned geometry can be recovered.

IndexedDB upgrades existing databases in place. Military rows use scenario and record IDs as a compound key. Order rows use scenario and order IDs. Journal rows use scenario and event IDs and carry an ordinal for chronological retrieval. A revision check guards military rows, order updates, journal append and the scenario revision within one transaction. Geography remains in its existing table.

Layers record category, color, visibility, opacity, editable state, display zoom range and source. Historical rasters render behind editable geography. Category priority determines order between groups and lower array indices render above higher ones within a group.

Every feature has a unique ID, owning layer ID, display name, geometry, properties, timestamps and optional color. Clean GeoJSON exports preserve the source property object and feature ID. Pacific Atlas GeoJSON adds `pacificAtlas` metadata as a foreign member alongside, and independent of, `properties`. It carries each feature’s display name and layer ID and the exported layer categories and source labels. Complete scenario exports preserve styles, camera and layer ordering as well.

The editor stores optional category fields in the existing property object. Territories use owner, controller, occupation status and effective date. Infrastructure uses classification, condition, capacity, unit and optionally junction IDs. Resources use resource type, production potential, unit and control. Installations use category, elevation, owner, controller and status. Regions use type, an ISO 8601 timestamp and a description. Source and notes are available where relevant. Imported values that do not fit a field remain editable in Additional properties. Custom layers use the JSON property editor.

Coordinates use longitude followed by latitude in decimal degrees. The editor validates structure, coordinate ranges, distinct vertices and ring closure. Polygon edits, GeoJSON imports and complete scenario file imports check area, ring self-intersections and hole containment within a bounded topology pass. Complex polygons are flagged for GIS review. A scenario import gets a new local document ID and retains feature and military relationships.

Historical raster records support `endDate`, `region`, `scale`, `collection`, `sourceMinZoom` and `sourceMaxZoom`. Earlier records use layer display limits for omitted native tile limits. West greater than east represents a Date Line crossing. XYZ URLs refer to externally served tiles and are not embedded.

See the [movement order guide](MOVEMENT_ORDERS.md) for route origins, trace references and order lifecycle.

## Version 5 additions and migration

Version 5 adds five collections. Each defaults to empty, so older documents need no manual changes.

| Collection | Contents |
| --- | --- |
| `terrain.datasets` | [Analytical dataset manifests](TERRAIN_DATASETS.md) the scenario depends on, in precedence order. Raster tiles stay external. A manifest whose tiles are unreachable is kept and reported as unavailable. |
| `infrastructureConditions` | [Campaign infrastructure conditions](HISTORICAL_TERRAIN_CORRECTIONS.md#campaign-infrastructure-conditions) that supplement source features without rewriting them. |
| `mobility` | [Mobility profiles and movement rules](GROUND_MOBILITY.md). |
| `assessments` | Stored route assessments with their dependency fingerprints. They are derived data and are recomputed when stale. |
| `executions` | [Execution records](MOVEMENT_EXECUTION.md). Each references an order of the same scenario; at most one open execution per order. |

Two layer kinds are added: **Terrain corrections** and **Campaign terrain**. Correction fields are stored in the feature property `terrainCorrection`, so other user properties are kept. Ground units and templates gain `mobilityProfileId`, and ground units gain `movementRole`. Ships gain `speedRestriction`, and naval formations gain `aggregateMaximumKnots` and `aggregateCruisingKnots`. Movement orders gain condition-specific `acknowledgements` (code, target, condition fingerprint, actor, reason, time).

**Migration.** Versions 1–4 are read and upgraded on import and on database open. Version 4 documents gain empty v5 collections and default rules (Warning policy, 500 m sampling). A legacy free-text order `acknowledgement` is retained and displayed, but it never authorizes a warning. Warnings must be acknowledged again against their current condition. Version 5 documents are upgraded to version 6 as described below. IndexedDB version 5 adds `executions`, `assessments` and `conditions` tables keyed by scenario and record id, and stores mobility rules and dataset manifests with the scenario revision. A movement commit writes the moved military row, the execution row and the journal event in one revision-checked transaction.

Branching a scenario (duplicate or import) assigns its executions to the new scenario id. Previous event identities are kept.

## v0.6.0 analytical additions

Scenario schema remains version 5. Optional dataset flags, checksums, effective assessment timestamps, data availability and execution condition-clock fields are additive. Legacy scenarios and PAAT manifests keep their identifiers. Existing assessments created before continuous vector checks require reassessment through the changed analytical rule fingerprint. Execution progress and journal history remain portable.

## Version 6 regional campaign clocks

Version 6 adds a required `campaign` object. Version 5 and earlier documents are migrated on import and on database open.

| Field | Contents |
| --- | --- |
| `regions` | Stable ID, name, clock `at`, optional `color`, optional `boundaryFeatureId` referencing a polygon feature, timestamps and revision. Exactly one region has `isDefault: true` and no boundary. |
| `schedules` | Departure records: order ID, subject ID, `departureAt`, status (`Scheduled`, `Paused`, `Started` or `Cancelled`), optional execution ID, diagnostic and reason. At most one open schedule per order. |
| `clocks` | Subject clock rows: independent subject ID, governing region ID, `lastSimulatedAt`, the position at that time and an optional override record. At most one row per subject. |
| `transfers` | Pending regional transfers: subject, execution, origin and destination regions, boundary arrival time, distance and position. At most one per subject. |
| `revision` | Changes with every campaign command. |

`campaignDate` mirrors the default region's clock. Validation rejects unknown region, order, subject or execution references.

**Migration.** A migrated scenario receives the **Campaign-wide** region at its existing `campaignDate` and no other regions, schedules or transfers. Executions that were advanced manually before v0.6.2 may have reached a later time than the campaign date. For each independent subject, the latest execution whose clock is beyond the region clock adds a subject clock row at the execution clock. A regional advance therefore continues from that time and does not repeat the movement. Executions, assessments, user feature properties and journal history are unchanged. Editors before v0.6.2 reject version 6 documents instead of silently discarding clocks. IndexedDB stores the `campaign` object with the scenario revision, so clock, position, execution and journal changes commit in one revision-checked transaction.

Railway execution state gains optional `phase` and `remainingSeconds` fields so a cancelled or interrupted loading or unloading keeps its remaining transition time.

## Version 7 resources and aviation

Version 7 adds resource tracking. It is a strict extension of version 6:

| Change | Contents |
| --- | --- |
| Inventory `quantity` | Now optional. A missing quantity is unknown and is never treated as zero. |
| Inventory `reserve` | Optional quantity kept back from movement. |
| `resourceProfile` | Optional on entities and templates: `capacities` (`resourceId`, optional `unit`, `capacity`, `reserve`) and `rules` (`resourceId`, `activity`, optional `perHour`, `perKm`, `modes`, `terrainModifiers`, `status`, `note`). |
| `lastAction` | Gains `consumption`. `lastInventoryAdjustment.previous` and `current` may be missing when unknown. |
| Journal | New event kinds **Resource consumption**, **Resource exhaustion** and **Resource replenishment**. |

**Migration.** Version 6 documents gain an empty aviation collection. Version 7 resource-only scenarios also default to an empty collection. Existing inventory rows, rule fields and user properties retain their stored values. Version 1 to 5 documents migrate through version 6 as before. Editors before v0.6.3 reject version 7 documents. See [Resources and consumption](RESOURCES.md).


The v0.7.0 aviation collection stores distinct air missions, aircraft allocations, status and flight phases, regional synchronization holds, onboard aviation fuel and recovery outcomes. Retained carrier movement intervals provide time-specific position fixes. Aircraft templates, airfield capabilities and organizational relationships remain in the existing military records. The repository stores the aviation collection with the scenario revision and commits it together with updated military records and journal events. No IndexedDB version change is required. See [Air operations](AIR_OPERATIONS.md).

## Aircraft characteristics revision (version 7, no version change)

Aircraft-type `specs` change within version 7:

| Change | Contents |
| --- | --- |
| Removed | `minimumRunwayMeters` and `reconnaissanceRangeKm`. Runway length stays on airfield capabilities. Reconnaissance missions use the standard range and combat radius. |
| Clarified | `fuelCapacityLitres` is internal fuel only. `ferryKm` and `combatRadiusKm` are internal-fuel figures. |
| Added | `externalFuelConfiguration` (text), `externalFuelCapacityLitres` (the external tanks alone), `externalFuelRangeKm` and `externalFuelCombatRadiusKm` (absolute distances with that configuration), `passengerCapacity` (excluding crew) and `cargoCapacityKg`. |
| Added | `archivedCharacteristics`: retired values kept as evidence, each `{ value, provisional? }`. Operational logic never reads it. |
| Air missions | Optional `fuelConfiguration`: `Internal` (default when absent) or `External`. |

**Migration.** Applied on every read, so files and IndexedDB rows upgrade without a version change. A stored `minimumRunwayMeters` or `reconnaissanceRangeKm` moves unchanged into `archivedCharacteristics`; when it was listed in `provisional`, the archive entry keeps `provisional: true` and the key leaves `provisional`. Gameplay packages that still name the retired fields load with those fields ignored. The shipped playable Japan scenario was updated directly: its 28 retired values were all provisional package values, so they were removed together with their package tags. Editors before this change drop the new fields and the archive when they save a file.

## Ship characteristics revision (version 7, no version change)

Ship-class `specs` and per-ship `overrides` share one schema:

| Change | Contents |
| --- | --- |
| Removed | `fullLoadTonnes` (standard displacement is sufficient) and `fuelType` (propulsion uses the unified `ship-fuel` resource). |
| Clarified | `standardTonnes` keeps its historical standard (Washington Treaty) definition. `fuelCapacityTonnes` is propulsion fuel. `carrierCapable` means conventional flight-deck operations. `aircraftCapacity` counts conventional aircraft. |
| Added | `lengthOverallMeters`, `seaplaneCapacity`, `troopCapacity` (excluding crew), `cargoVolumeM3` (independent of `cargoTonnes`), `aviationFuelCapacityLitres`, `tankerCapacityTonnes` (transferable fuel cargo) and `commissioningDate` (class: first vessel; a ship override sets that vessel's own date). |
| Added | `archivedCharacteristics`, as for aircraft. |

All capacities describe the design. Current loads stay in inventories, which are unchanged. Validation warns, never blocks, when a ship's inventory exceeds a known design capacity: ship fuel against propulsion plus tanker capacity, aviation fuel against `aviationFuelCapacityLitres`, and general supplies against `cargoTonnes`. Unknown capacities set no limit. Cargo volume is not checked yet. **Migration** works like the aircraft revision: on every read, a stored `fullLoadTonnes` or `fuelType`, on a class or a ship override, moves unchanged into `archivedCharacteristics`. No shipped scenario contained either field.

### Naval logistics fields (dictionary revision 4)

- Aircraft types: `specs.seaplane` (boolean, floatplane or flying boat). Seaplane types need `seaplaneCapacity` on a ship host; other types need `carrierCapable`.
- Ground and air units: position mode `hosted` with a ship or naval formation `hostId` means embarked. Air units on a host without aviation capacity are carried, not operated.
- Naval formations created as convoys carry `additional.convoy` (`{ convoy: true, createdAt, origin }`) and `classification: 'Convoy'`.
- Ship fuel inventory capacity, when no inventory capacity is stated, is class `fuelCapacityTonnes` plus `tankerCapacityTonnes`.

No migration is needed: all fields are optional and existing records read unchanged.

## Shared-campaign participation records (v0.9.0, server only)

These collections exist only in shared campaigns, as `play.*` rows next to the scenario rows. They are never written to `.scenario.json`, so the portable format and its schema version are unchanged. Schemas are in `packages/shared-campaign/play.ts`, and `validate.ts` checks their invariants: unique IDs, one owner, grants that name members, and revisions numbered in order.

| Collection | Holds |
| --- | --- |
| `play.members` | Account ID, display name, role (owner, admin, player, observer), factions, note |
| `play.grants` | Member, target record or branch, hierarchies followed, allow or deny, view, edit and order rights, optional record kinds |
| `play.rules` | Audience (everyone, faction, command, player), target (all, faction, branch, record, layer), information categories shown or hidden |
| `play.settings` | Own-faction and allied defaults, campaign-wide categories, revise and withdraw statuses, attributes players may edit |
| `play.intelligence` | Reported contacts with audience, position, accuracy, observation time, estimates, confidence, source, disclosed characteristics, umpire notes and history |
| `play.submissions` | Player orders: kind, status, subjects, immutable revisions, history, response and links to the authoritative order, mission or schedule |
| `play.adjudications` | Authoritative outcome, applied effects, per-audience disclosures and journal event IDs |
| `play.notifications` | Activity items with audience and record IDs (the latest 600) |

Restricted views also carry `play.control` (the viewer's resolved rights) and `play.reports` (the disclosures addressed to the viewer). The server derives both and never stores them. Migration `0090_player_participation.sql` widens the role and visibility checks, maps v0.8.0 `member` rows to `observer` and makes each campaign's first member its owner.

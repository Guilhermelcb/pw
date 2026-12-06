# Military editor

Open **Military** to manage orders of battle, installations, templates, factions and commands. **Formation sandbox** creates a separate fictional scenario with a deep ground hierarchy, nested physical naval groups, carrier and airfield hosts, and temporary attachments. **Military sandbox** remains available.

## Organization

| Perspective | Relationship | Use |
| --- | --- | --- |
| Administrative | Organizational parent | Permanent order of battle |
| Operational | Operational attachment | Temporary assignment for operations |
| Command | Responsible command | Command responsibility |
| Physical | Position relative to a formation | Groups sharing a physical center |
| Hosted | Position inherited from a ship or installation | Embarked or based aircraft |

Branches and breadcrumbs follow the selected perspective. Open **Military** with a map record selected to reveal its branch, or use **Locate** to center on a selected record. Search, domain and assignment filters expose detached and unassigned entities. Branches, large result lists, and member lists show a bounded set of records at once. Large reference pickers show faction, designation, type, ancestry and source ID when available.

Set relationships in the record editor, or select several records and use **Preview batch**. Confirming applies the whole change together. Creating a formation from the selection changes the administrative parent and leaves the members at their existing positions. Deleting or dissolving a record previews how dependents will be detached or reassigned. Duplication offers a record-only copy, a structural copy, or a complete copy with subordinate records. Structural copies omit individual ships and squadrons.

Compatibility profiles in **Organization settings** use keys such as `Administrative:naval` and `Operational:ground` with arrays of child record kinds. **Warn** permits reviewable exceptions, **Enforce** rejects policy violations, and **Allow** permits unusual combinations. Missing references, wrong reference types, self-links and cycles remain integrity errors. Commands can use custom aviation or mixed-domain organization levels without a position. Authority and access remain application concerns for a later release.

## Physical positions and headings

WGS 84 coordinates are longitude and latitude in degrees. Independent records store their own coordinates. Relative records resolve against a parent formation using metres. A hosted squadron resolves to its carrier or aviation installation. Moving an independent formation changes its stored center. Attached descendants and hosted squadrons follow through pose resolution. Administrative links remain independent of this operation.

| Frame | Positive first axis | Positive second axis |
| --- | --- | --- |
| Geographic | East | North |
| Formation local | Forward of the center | Starboard of the center |

Headings use degrees clockwise from true north, normalized to the interval from 0° inclusive to 360° exclusive. A relative heading adds to the resolved heading of the parent. An absolute heading stays fixed. A relative naval record without an explicit heading inherits its parent's orientation. Formation-local offsets rotate with that orientation. Geographic offsets remain aligned with east and north. Resolution uses geodesic offsets and wraps longitude at the Date Line.

Select a naval group and open **Physical formation**. Fit the viewport to the member positions, move the independent center on the main map, or enter a heading. Use the member buttons to inspect or edit offsets. Physical attachment and transfer default to preserving the resolved position and heading. Explicit offset placement moves the member to the entered position. Detach retains the resolved position and heading. Recenter changes the center and recalculates direct offsets to preserve member positions. Layout presets are named sets of labeled local positions defined in **Organization settings**. Preview shows the member assignments before one undoable application.

## Naval transport and replenishment

**Embarkation.** Ground and air units can embark on a ship or a naval formation (position mode `hosted`, shown as *Embarked*). They follow the carrier through pose resolution and disembark at its current position or at a landing point picked on the map. Embarked ground personnel (`strength.present`, else `reportedPresent`) are checked against the summed `troopCapacity` of every ship in the carrier's physical tree under the capacity policy (Warn or Enforce). Unknown strength or capacity produces an "unverified" warning, never an assumed value. Air units on a ship or formation without aviation capacity are carried as cargo, not operated; no cargo or volume check is applied to them.

**Convoys.** *Form convoy* creates a naval formation (`classification: 'Convoy'`, tag in `additional.convoy`) at the units' position and embarks the units on it. All units must belong to one faction. The convoy speed is an administrator gameplay value (`aggregateCruisingKnots`); when it is left empty, movement planning reports the speed as unknown. Ships can be attached to a convoy like any formation. A convoy is removed when its last unit disembarks and no ship joined it. Checked records in the workspace are included in the convoy or embarkation.

**Seaplanes.** Aircraft types have a `seaplane` flag (floatplane or flying boat). Ships with `seaplaneCapacity` host seaplanes and launch missions, including reconnaissance, exactly as carriers do; conventional aircraft need a flight deck (`carrierCapable`). Seaplane slots and flight-deck capacity are counted separately.

**Oiler fuel transfer.** A ship whose class has `tankerCapacityTonnes` transfers ship fuel from its cargo to chosen ships or to every ship of a naval formation. The oiler keeps its own propulsion bunkers (class `fuelCapacityTonnes`) and its inventory reserve. Without a total, receivers are filled as far as cargo allows; with a total, it is shared in proportion to free capacity; explicit per-ship amounts override the share. Ships with an unknown quantity or capacity are listed and receive nothing. Distance to each receiver is shown but does not limit the transfer; no transfer rate or time is assumed. Shared campaigns use the operations `fuel.transfer`, `transport.embark`, `transport.disembark` and `transport.convoy`.

## Semantic zoom

The default map perspective uses physical formations. The map can also follow Administrative, Operational, or Command links or show Individual records. Scenario settings can override minimum display zoom by domain, kind or normalized organizational level. A record can override its own threshold. Organizational depth alone has no effect on thresholds.

A positioned unit can be represented by a nearby ancestor below its own threshold. The maximum separation is configurable. Dispersed units retain their own symbols, with a dispersion indicator on the ancestor. Naval units in separate physical groups retain separate symbols in organizational perspectives. A command without a position can use a display anchor derived from the spherical mean of positioned descendants. The anchor is a map value and is never written to the record. Selected units have a separate visual overlay and remain inspectable when aggregated or explicitly hidden. Set independent and expansion zooms per record. Dispersion limits can also be configured by domain, kind or record.

Map controls expand one level, show all descendants, collapse within dispersion limits, or isolate a formation. Reset restores automatic behavior. Military display preferences control labels and indicators. Symbol features have stable IDs and carry faction, status and class details. Display changes leave the organization and positions intact.

Military symbols are drawn at their resolved geographic positions. Units at the same coordinates show a stacked symbol; repeated clicks cycle through units under the pointer. Zooming in separates units only when their geographic positions differ.

## Statistics, templates and inventory

Ground strength uses a `Direct` or `Aggregate` basis. Direct records contribute to the modeled subtotal. A reported personnel total can cover its subtree, and an equipment report can cover a specific equipment type across the subtree. A parent's preferred report replaces covered contributions while the modeled subtotal remains visible. A complete modeled composition can take precedence, and an explicit authority selection overrides the default. Partial coverage exposes an unmodeled remainder when the report and subtotal are both known. A blank quantity is unknown. Descendant totals are scoped to the active perspective. Air composition supports authorized, present, operational and damaged counts by template. Operational and damaged counts describe distinct subsets of present aircraft. Legacy row quantity retains its meaning as present. Each fully specified field in a complete squadron composition is authoritative. Otherwise the reported field supplies the total where available. Conflicts are flagged with both source values retained. Host capacity uses the authoritative present quantity and warns when coverage is incomplete.

Templates use stable IDs. Explicit ship characteristics override class characteristics. Custom fields resolve from template defaults, then template values, then entity overrides. Mutable crew, damage, condition and inventories remain on the entity. Ship class measurements use tonnes and knots. Aircraft range and radius use kilometres, endurance uses hours, and payload uses kilograms. Mission profiles carry separate values. Template packages include referenced faction dependencies.

Inventory rows have a resource, unit, optional quantity, and optional capacity, reserve or exception. A blank quantity is unknown and differs from zero. Templates and entities can carry a `resourceProfile` with capacities and consumption rules; see [Resources and consumption](RESOURCES.md). Resource definitions supply stable IDs, a canonical unit and a map of unit conversion factors. Aggregates combine compatible quantities using those rules. The reserved `ship-fuel` resource uses tonnes or kilograms and is the current-fuel authority. For earlier records, a compatible, unambiguous inventory row takes precedence over `fuelTonnes`. If there is no fuel inventory, migration creates one from `fuelTonnes`. Multiple or conflicting candidates remain visible for review and retain their source values. Only a designated compatible row represents current fuel.

For a point in a geographical Installation layer, choose **Create military installation**. The record retains coordinates, source properties and a reference to the original point. **Show original GIS marker** restores the overlapping geographical symbol if desired.

## Import and administrative journal

Military imports accept mapped CSV, mixed JSON arrays and version 1 template packages. References resolve by expected type, using stable IDs, names, designations, and source IDs. Contextual JSON references can disambiguate by source namespace, faction or parent. Ambiguities require a more specific reference. Duplicate strategies are explicit. You can reject matches, skip matches and remap the incoming IDs, or update matched templates or matched entities. Updates preserve fields omitted from the input. Review create, update, skip, remap, warning and error counts before confirming the atomic import.

**Event journal** shows scenario-local actions, newest first. Filter by event type, entity ID or transaction and search names, summaries or reasons. Record details show relevant before and after fields. Recorded time identifies when the administrator acted and campaign time identifies the scenario date. Deleting a record preserves its events. Undo and redo append compensating entries. For a storage conflict, export the working scenario or reopen the newer local version.

The movement planner uses a read-only subject query for manually plotted routes. It identifies independent position, required detachment, resolved characteristics, physical followers and hosted followers. Existing position tools are administrative authoring actions. They leave campaign time and resource quantities intact.

Historical characteristics come from the reference catalog. See [REFERENCE_CATALOG.md](REFERENCE_CATALOG.md) for the research pack, the import workflow, applying a catalog to a scenario and the completeness dashboard.

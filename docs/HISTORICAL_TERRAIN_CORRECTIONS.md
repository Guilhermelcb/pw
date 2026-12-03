# Historical terrain corrections and campaign changes

A modern dataset is a **provisional baseline**. Historical corrections and campaign changes override it without ever modifying the source tiles.

## Correction polygons

A correction is an ordinary scenario feature: a Polygon or MultiPolygon on a layer of kind **Terrain corrections** (historical) or **Campaign terrain** (campaign changes). Its correction fields live under the `terrainCorrection` property, so GeoJSON export and import, undo and redo, and the journal treat corrections like any other feature. Other properties of the feature are preserved.

| Field | Meaning |
| --- | --- |
| `terrain` | The properties this correction defines, using the [analytical property](TERRAIN_ANALYTICS.md) names and units. Only these properties are overridden. |
| `dominantLandCover` | Shortcut for a composition of 100 % of one class. Ignored when `terrain.landCover` is set. |
| `effectiveFrom`, `effectiveUntil` | Campaign-time interval. The start is inclusive and the end exclusive. Omitted ends are open. |
| `priority` | Integer; higher wins within the same layer and effective date. |
| `enabled` | Disabled corrections keep their history but are ignored. |
| `evidence` | Documented, Interpreted, Modern baseline, Coarse reference, Provisional, Fictional or Unknown. |
| `source`, `notes`, `revision` | Provenance. When no revision is given, a fingerprint of the geometry and fields is used. |

Invalid correction fields disable the correction and the inspector shows why. Holes are respected. Polygons crossing the Date Line are unwrapped and apply on both sides.

## Precedence

For each property at a point, the candidates are the enabled corrections that contain the point, are effective at the campaign time and define that property. They are ordered by:

1. layer (historical before campaign);
2. effective-from date;
3. priority;
4. feature id.

The last candidate wins. When two candidates share layer, date and priority but define different values, the result is still deterministic (feature id decides). The assessment then reports an `override-conflict` warning naming both corrections, so an administrator can set a priority.

Corrections are found through a 1° spatial grid, so a sample tests only the polygons whose bounding boxes cover its grid cell.

## Authoring

1. Create a layer of kind **Terrain corrections** or **Campaign terrain**, or use the sandbox's layers.
2. Draw a polygon or import GeoJSON polygons.
3. In the feature inspector, use **Historical terrain correction** (or **Campaign terrain change**). Choose the dominant land cover, corrected surface, wetness, other numeric terrain values, effective dates, priority, enabled state, evidence, source and notes, then **Save terrain correction**. **Remove correction fields** keeps the polygon and removes its effect.
4. Inspect the result with **Inspect terrain at a map point**. The inspector names the correction that supplied each property and its evidence.

Creating, modifying and deleting a correction writes a journal event (`Terrain correction created`, `modified`, `deleted`). Saving a correction marks affected route assessments as stale.

## Campaign infrastructure conditions

Roads, railways and rivers keep their historical source properties. Campaign changes to them are stored separately in `infrastructureConditions`. Each condition has:

- a feature;
- a condition: Operational, Damaged, Closed, Destroyed or Unknown;
- optionally whether a crossing is available;
- an effective interval, priority and enabled flag;
- a reason, source and actor.

The latest applicable condition by date, priority and id wins. Source features are interpreted without rewriting them: free-text `condition`, `crossing`, `bridge`, `bridgeId`, `effectiveDate` and `endDate`. Use the campaign condition panel in the feature inspector of a road, railway or river.

## Sandbox examples

The **Terrain & Movement sandbox** includes fictional corrections over the fictional fixture: forest over modern farmland, a smaller settlement with a hole, a historical swamp and a pre-reclamation shoreline (historical), plus a flood effective 20 December 1941 (campaign). The Kestrel North Spur railway carries a campaign `Closed` condition. All are labelled `Fictional` and are not historical reconstructions.

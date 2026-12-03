# Terrain analytics

## Properties

Every analytical property is optional. A missing value means **unknown**, never zero.

| Property | Unit |
| --- | --- |
| `surface` | `land`, `inland-water`, `sea` or `mixed` |
| `landFraction` | 0–1 |
| `landCover` | Composition: class → fraction (0–1) |
| `elevationMeters`, `elevationMinMeters`, `elevationMaxMeters` | metres |
| `slopeDegrees`, `slopeMaxDegrees` | degrees, cell mean and maximum |
| `ruggedness` | metres, standard deviation of source elevation within the cell |
| `vegetationDensity`, `wetness`, `seasonalWater`, `urbanFraction` | 0–1 |

## Taxonomy

Land-cover classes describe cover only: open ground, grassland, scrub, agricultural land, plantation, forest, dense forest or jungle, wetland, swamp, mangrove, urban, bare ground, sand, rocky terrain, snow or ice, inland water, coastal water, open sea, unknown. Slope, wetness, land/water and infrastructure are separate characteristics, so a location can be forested, steep and crossed by a road at the same time. The vocabulary is an initial, configurable list and not a historical ontology.

WorldCover classes translate as follows: tree cover → forest (it does not distinguish jungle or plantation), shrubland → scrub, grassland, cropland → agricultural, built-up → urban, bare → bare, snow → snow/ice, permanent water → water, herbaceous wetland → wetland, mangroves → mangrove, moss and lichen → open ground.

The dominant class is the largest fraction. Ties resolve in taxonomy order.

## Sampling and precedence

`sampleTerrain(point, context)` returns raw and effective values, the dominant class, the source of each property, dataset coverage, applied corrections, conflicts, missing properties and a completeness level. Precedence is decided property by property:

1. Analytical datasets, in the order of `terrain.datasets`. The first covering dataset with a value supplies it.
2. Historical corrections (layers of kind **Terrain corrections**).
3. Campaign changes (layers of kind **Campaign terrain**).

Higher layers replace only the properties they define. A correction that sets land cover also derives `urbanFraction` and `wetness` from it unless it sets them explicitly. Completeness is `complete` when surface, land cover and slope are known and every covering tile is loaded. It is `unknown` when none of the three is known, and `partial` otherwise.

Analytical resolution does not constrain geography. Routes, positions and corrections stay continuous coordinates; a sample reads the cell that contains the point.

## Coarse and fine evidence

Land/water evidence is **coarse** when it comes from a `Coarse reference` dataset or from a dataset coarser than `coarseResolutionMeters` (2,000 m). It is **fine** for finer datasets and **documented** for corrections with Documented, Interpreted or Fictional evidence. Coarse evidence never blocks movement on its own. It produces warnings and unknown intervals.

## Route analysis

`assessRoute(scenario, order, environment)` samples the stored route geometry and never changes the order:

- Each leg is divided into pieces no longer than `mobility.rules.samplingMeters` (500 m by default). The step grows if needed so a route uses at most `maxSamplesPerRoute` samples (4,000 by default).
- Each piece is sampled at its midpoint and evaluated against the subject's mobility (see [ground mobility](GROUND_MOBILITY.md)).
- Consecutive pieces with the same status, speed, limiting entity, dominant class, surface, completeness, 2° slope band, applied corrections and reasons merge into one **interval**.
- River crossings are line intersections between the route and **Rivers** features. A crossing counts as documented only when a bridge or ford point lies within 250 m or the traced road says so. An intersection alone never implies a bridge.
- Mode transitions are recorded at exact leg boundaries.

The summary records length by mode and by dominant class, unknown and impassable metres, the elevation range, maximum slope, moving and transition time when every input is known, and excluded factors. Feasibility is:

- **Blocked** when any interval is impassable, a crossing is impassable, or an error diagnostic exists;
- **Incomplete** when anything is unknown;
- **Feasible with warnings** when warnings remain;
- **Feasible** otherwise.

Diagnostics include ground over water, uncertain coarse water, mixed coast cells, wetland, slope limits, missing terrain, unverified crossings, naval land crossings, uncertain naval passages, traced infrastructure over water, unconfigured transitions and correction conflicts.

## Dependencies and staleness

An assessment stores fingerprints of its dependencies:

- the route;
- the subject's structure and characteristics;
- dataset ids and revisions;
- the corrections intersecting the route's bounds;
- infrastructure conditions;
- traced infrastructure;
- mobility rules and profiles.

Any change makes the assessment **stale**, and the readiness panel names the changed dependency. Editing a correction elsewhere in the world does not invalidate an unaffected route.

## Visualization

**Analytical terrain → Analytical layer** draws a grid over the current view from the same sampling function. The layers are land cover, slope, wetness, data completeness and corrections applied. **Inspect terrain at a map point** opens the terrain inspector. It shows dataset and effective values side by side with the source, evidence and revision of each property. Changing the visual basemap never changes these results.

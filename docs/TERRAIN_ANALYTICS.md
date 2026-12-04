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
| `vegetationHeightMeters` | metres |
| `vegetationDensity`, `wetness`, `seasonalWater`, `permanentWater`, `waterOccurrence`, `intermittentWater`, `floodplain`, `urbanFraction` | 0–1 |

## Taxonomy

Land-cover classes describe cover only: open ground, grassland, scrub, agricultural land, plantation, forest, dense forest or jungle, wetland, swamp, mangrove, urban, bare ground, sand, rocky terrain, snow or ice, inland water, coastal water, open sea, unknown. Slope, wetness, land/water and infrastructure are separate characteristics, so a location can be forested, steep and crossed by a road at the same time. The vocabulary is an initial, configurable list and not a historical ontology.

WorldCover classes translate as follows: tree cover → forest (it does not distinguish jungle or plantation), shrubland → scrub, grassland, cropland → agricultural, built-up → urban, bare → bare, snow → snow/ice, permanent water → water, herbaceous wetland → wetland, mangroves → mangrove, moss and lichen → open ground.

The dominant class is the largest fraction. Ties resolve in taxonomy order.

## Sampling and precedence

`sampleTerrain(point, context)` returns raw and effective values, the dominant class, the source of each property, dataset coverage, applied corrections, conflicts, missing properties and a completeness level. Precedence is decided property by property:

1. Analytical datasets ordered by evidence and resolution. The first covering source with a value supplies each property. Catalog order breaks ties.
2. Historical corrections (layers of kind **Terrain corrections**).
3. Campaign changes (layers of kind **Campaign terrain**).

Higher layers replace only the properties they define. A correction that sets land cover also derives `urbanFraction` and `wetness` from it unless it sets them explicitly. Completeness is `complete` when surface, land cover and slope are known and every covering tile is loaded. It is `unknown` when none of the three is known, and `partial` otherwise.

Analytical resolution does not constrain geography. Routes, positions and corrections stay continuous coordinates; a sample reads the cell that contains the point.

## Coarse and fine evidence

Land/water evidence is provisional for modern observations and coarse reference layers. Documented or fictional vector claims can block execution in the scenario. Raster evidence still uses a 2,000 m resolution threshold for a fine documented or fictional source. Corrections retain their own evidence classification.

## Route analysis

`assessRoute(scenario, order, environment)` samples the stored route geometry and never changes the order:

- The base sample step is `mobility.rules.samplingMeters` (500 m by default). The planner can grow it for long routes, refine it for finer regional cells and add mandatory cuts at vector boundaries. `maxSamplesPerRoute` is a base sampling budget.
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
- the active corrections near the route corridor;
- effective infrastructure conditions;
- traced infrastructure;
- mobility rules and profiles.

A changed dependency makes the assessment **stale**, and the readiness panel names the changed dependency. Editing a correction elsewhere in the world does not invalidate an unaffected route.

## Visualization

**Analytical terrain → Analytical layer** draws a grid over the current view from the same sampling function. The layers are land cover, slope, wetness, data completeness and corrections applied. **Inspect terrain at a map point** opens the terrain inspector. It shows dataset and effective values side by side with the source, evidence and revision of each property. Changing the visual basemap never changes these results.

## Continuous route intersections

Assessment follows great-circle route legs. A packed bounding-box index narrows candidates for each short geodesic section. Polygon and correction edges split the analysis at their entry and exit distances, including interior rings and Date Line crossings. The distance interval reflects the precision of the route and vector source. Raster properties still come from dataset-aware sample intervals. The two kinds of evidence are presented separately.

Documented and fictional vector land intersections block naval execution in the scenario. A channel or harbor represented by reliable water geometry can supersede a coastline. Modern or coarse claims remain review warnings, with exact affected sections highlighted when available. Ground assessment checks water polygons and river centerlines. Crossings use explicit records and date-effective conditions. Proximity to infrastructure alone leaves the crossing unverified. Historical correction polygons can exclude explicitly identified modern river features.

The route sampler reads cells in batches of up to 256 locations. Each load retains its tile until all points in the group have been read. The LRU can evict it afterward. Distinct states include outside coverage, unloaded, loading, unavailable, corrupt, unsupported and nodata. Missing bands are listed independently. Dataset retry can flag an earlier incomplete result for review when missing data becomes available. Registered region bounds are visible with the Dataset coverage overlay.

Assessment dependencies include the conditions currently effective near the route. The display reports the evaluation time and the next applicable boundary separately. A later time with the same effective inputs preserves readiness. Execution previews stop at a boundary that falls within the step and prompt reassessment from the last committed distance.

### Shoreline decisions and crossing spans

Continuous vector intersections divide routes into bounded surface spans. A nonzero interval of documented land blocks naval movement. Detailed modern vector land blocks by default and carries its modern source label, including on traced sea lanes. Under **Review land intersections**, detailed modern land requires a scoped review. Generalized land findings also require review. Mixed edge samples create uncertainty. Missing geographical coverage remains explicit. Tangential and collinear coastline contact is distinguished from an interior land span. A shared edge between land polygons still represents land.

Historical channel and campaign water corrections take precedence when they define the relevant surface property. An administrator can approve an individual detailed modern land finding in **Route terrain analysis**. The exception binds the signed-off reason, actor and time to the route, subject, span, source and dataset revision. Change the geometry or source and reassess the span. Navigable channels require supporting water geometry, such as a documented historical water correction. A centerline can describe a planned navigable river while the surface check still evaluates the continuous route.

The vector provider indexes shoreline edges and preserves holes and multipart geometry. Findings depend on source resolution, geodesic subdivision and finite tolerances. The bundled GSHHG build validates its regional polygon topology before packaging. Imported source quality remains part of the manifest and administrative review.

See [Infrastructure crossings](INFRASTRUCTURE_CROSSINGS.md) for effective river associations and [Terrain datasets](TERRAIN_DATASETS.md) for the regional shoreline build.

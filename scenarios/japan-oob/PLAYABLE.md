# Playable Japan 1941 test scenario (v0.8.1)

[`japan-1941-12-08.playable.scenario.json`](japan-1941-12-08.playable.scenario.json) is a test copy of the imported Japan 1941 scenario for exercising movement, air operations, resources and regional clocks. **Its gameplay values are provisional game values, not historical data.** Nothing here was researched or verified.

Open `/japan1941-playable` on the site, or **Scenario files → Japan 1941 · playable test (provisional values)**. The standalone HTML file does not embed this 5 MB scenario: import the file instead. In shared mode, create a campaign from the file.

## Contents

| Part | Content |
| --- | --- |
| Military records | The 832 imported records with unchanged source quantities (strength, equipment, aircraft present and authorized), plus 7 templates created by the gameplay package |
| Roads | 1,749 features, Natural Earth 10m roads (modern baseline) |
| Railways | 933 features, Natural Earth 10m railroads (modern baseline) |
| Rivers | 114 features, Natural Earth 10m river and lake centrelines |
| Terrain | The existing analytical datasets: Singapore and Johor, Luzon surface, Laguna elevation and surface water. Elsewhere, coarse Natural Earth land and lakes |
| Regional clocks | Three test regions added to the original one: northern theatre (Manchuria, North China, Korea, Japan); Central and South China and Taiwan; southern operations (Indochina, Malaya, Philippines). Boundaries are simple rectangles, not historical theatre limits |

Infrastructure covers six operational regions with substantial deployments: Manchuria and North China, Central China, South China and Taiwan, Indochina and Malaya, Luzon, and Japan and Korea. Every feature carries `source`, `confidence: Modern baseline`, `condition: Unknown` and a `historicalStatus` note. Historical corrections stay separate (see [historical terrain corrections](../../docs/HISTORICAL_TERRAIN_CORRECTIONS.md)). Administrators edit, delete or extend features in the editor or import more GeoJSON into any editable layer, locally or through **Administration → Layers and GIS import** in shared mode.

Rebuild the geography (downloads about 20 MB from Natural Earth, checked against pinned SHA-256 digests):

```bash
sh tools/geography/fetch-natural-earth.sh
```

```bash
python3 -I tools/geography/build-operational-network.py
```

Rebuild the scenario from the original file, the geography and the gameplay package:

```bash
pnpm exec vitest run tools/build-playable-japan.test.ts
```

## The provisional gameplay package

[`provisional-gameplay.json`](provisional-gameplay.json) (`japan-1941-provisional`, version 1) holds every gameplay value. It is applied by the same domain operation as **Military → Organization settings → Gameplay configuration** (local) and **Administration → Gameplay configuration** (shared), so it can be replaced at any time **without rebuilding the scenario**:

- Applying a new version replaces the previous package in place: templates, profiles and record assignments are updated by ID.
- Campaign state is kept: current inventories, aircraft availability and airfield condition are not reset unless **Reset campaign state** is ticked.
- Source values always win. The package fills only unknown aircraft characteristics and never changes imported quantities. Removing the package restores the 832 source records.
- Everything the package creates has an ID beginning with `gameplay:japan-1941-provisional:`, and every record it touches carries `additional.gameplay` with the package ID and version.

| Area | Provisional values |
| --- | --- |
| Ground mobility | Three profiles: foot (road 4 km/h, off-road 2.5 km/h), animal-drawn artillery (3.5 / 2 km/h), mechanized (18 / 8 km/h); rail eligible at 25 km/h; road class, condition and land-cover modifiers; a provisional speed for unknown land cover |
| Ground templates | Infantry division, brigade or group, regiment or battalion, artillery or anti-aircraft, armored or mechanized, engineer or support. Each sets a mobility profile, supply and fuel capacities with reserves, and stationary and moving consumption |
| Assignment | By role first (Armor, Artillery and Anti-aircraft, Engineer), then by echelon (Division; Brigade and Group; everything else as regiment) |
| Initial inventories | Full capacity: for example 900 t of general supplies and 60,000 L of ground fuel for a division |
| Aircraft | Cruise and maximum speed, combat radius, ferry range, endurance, fuel capacity and consumption, payload and minimum runway for each Ki-series type, filled only where the template has no value |
| Aircraft availability | 80% of aircraft present are operational, rounded down |
| Airfields | One "Army airfield" capability for every airbase: 1,200 m unpaved runway, 60 aircraft, 24 launches and 20 recoveries per hour; 400,000 L of aviation fuel (capacity 500,000 L, reserve 40,000 L) and general supplies |

To change values, edit a copy of the JSON, raise its `version`, and apply it from the gameplay panel. To change individual units, use **Bulk edit** instead; a later package version overrides bulk edits of the fields it sets.

## Acceptance

`tests/unit/gameplay.test.ts` and `tests/unit/playable-operations.test.ts` cover the package (source quantities unchanged, replacement in place, removal) and complete operations on this file: a division planned along a traced road, assessed, started with an approved provisional speed for unknown land cover and advanced 24 hours while consuming supplies, and a Ki-27 patrol validated, scheduled and flown from a configured airfield with aviation fuel drawn from the host, followed by replenishment. Every route diagnostic in that test has a corrective action.

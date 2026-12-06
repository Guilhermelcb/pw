# Japan 1941 acceptance review

The scenario represents 781 source rows in 832 military records. The source snapshot remains the authority for reported figures. The organization, geographic anchors and editable positions are scenario interpretations. [Source snapshot and interpretation rules](README.md)

## Aircraft accounting

IJAAS row 3 reports 1,322 aircraft. The known type compositions on the distinct aviation unit records sum to 1,509. The administrative hierarchy traces the complete difference to the Southern Expeditionary Army, row 84. Each row's category cells and each known composition remain in the scenario.

| IJAAS row | Command | Reported category sum | Known descendant composition | Composition minus reported |
| --- | --- | ---: | ---: | ---: |
| 4 | General Defense Command | 65 | 65 | 0 |
| 26 | Kwantung Army | 529 | 529 | 0 |
| 68 | China Expeditionary Army | 194 | 194 | 0 |
| 84 | Southern Expeditionary Army | 534 | 721 | +187 |
| 3 | Imperial GHQ | 1,322 | 1,509 | +187 |

The Southern branch can be reconciled arithmetically at three points without assuming how the workbook totals were compiled.

| IJAAS source rows | Contribution | Arithmetic |
| --- | ---: | --- |
| 85–89 | +6 | The 7th Transport Sentai reports 48. Its four Chutai report and type 6, 6, 21 and 21, totaling 54. |
| 94, 98–122 | +434 | The 3rd Air Division reports 21, equal to the direct air units on rows 98–99 (16 and 5). Its 3rd, 7th, 10th and 12th Air Brigades on rows 100, 106, 113 and 119 report 105, 152, 93 and 84. Each brigade subtotal equals its own unit detail. |
| 84–85, 90, 94, 123 | −253 | The four immediate command reports under the Southern Expeditionary Army are 48, 31, 21 and 181, totaling 281, compared with the army report of 534. The army report's scope is unresolved. |
| **Net** | **+187** | **6 + 434 − 253.** |

Each of the 82 typed unit rows agrees with its numeric category cells when those can all be parsed. IJAAS row 7 includes `x9` in the Recon/Other cell. The row's other two numeric category cells sum to 18, and its Ki-27B and Ki-15-II composition separately totals 18. The eight untyped rows remain unknown. [Aviation source snapshot](source/ijaas.json)

| IJAAS row | Aviation unit without type composition |
| ---: | --- |
| 13 | I Training/4th Sentai |
| 19 | 105th Heavy Training Sentai |
| 25 | 4th Training Sentai |
| 36 | Air Photo Unit |
| 64 | HQ under Kwantung Army Flight School |
| 65 | 206th Training Sentai |
| 66 | 208th Training Sentai |
| 67 | 54th Training Chutai |

## Strength, attachments and placement

- **Personnel.** Known direct personnel sum to 1,336,177, equal to GHQ's report. Parent aggregate figures are preserved separately. The 18 unknown direct counts are IJA REAL rows 26, 43, 66–68, 85–86, 117–120, 154 and 477–478, plus IJAAS rows 95–97 and 124. They include depot divisions, coastal and mountain units, and four anti-aircraft units. [Army snapshot](source/ija.json) · [Aviation snapshot](source/ijaas.json)
- **Equipment.** The review lists 15 artillery and 15 vehicle discrepancies. Thirteen vehicle rows repeat the same 234 versus 235 HQ mismatch. The records use the reported category totals and preserve textual breakdowns as evidence. Native aggregation counts each quantity once. [Per-row review](review.json)
- **Overlap and attachments.** All 781 source row keys occur once among 767 canonical source-bearing records. The 14 merges are 13 corps/army, command, or faction cross-tab matches and the two occurrences of the 144th Regiment (IJA REAL rows 13 and 580). Its administrative parent is the 55th Division and its operational parent is the South Seas Detachment. The 24th Sentai and 45th Light Sentai retain distinct administrative parents and operational attachments from row notes. The 124th Regiment loan on row 631 still needs its destination identified. [Army snapshot](source/ija.json) · [Aviation snapshot](source/ijaas.json)
- **Physical locations.** Of 618 ground records, 151 use explicit source locations, 96 use representative independent offsets around inherited locations, and 371 use formation-relative offsets from positioned ground parents. Explicit source locations take precedence. All 90 aviation units use hosted positions at 39 airbases. The airbase inventory distinguishes historical existence from coordinate precision. Three installations have verified historic site coordinates. [Place-name evidence](PLACE_NAMES.md) · [Airbase inventory](AIRBASES.md)

## Corrections in a scenario copy

Open **Scenario files**, choose **Duplicate**, and make corrections in the copy. Use the **Military** workspace to find a unit and review its administrative and operational parents. The inspector displays imported deployment notes separately from current positions. Use **Reposition on map** for an independent unit. Use **Edit record → Physical position** or the formation's **Physical formation** controls to attach or detach ground units. Edit the host for an air unit's assignment or move the airbase to carry its hosted aircraft. Record the source and reasoning for each override in the unit's notes. At a dense map point, the counter tracks the number of displayed coincident records, and the inspector lists the clicked counters for direct selection. Enable **Show individual detail** to expose members collapsed by semantic zoom.

## Characteristics and readiness

The scenario includes identification and role evidence for all 22 aircraft templates. Two exact model rows have provisional cruise and maximum speeds derived from period estimates, with original values and altitudes preserved. Historical range and normal fuel-load estimates remain in evidence with their source definitions. Ferry range, combat radius, endurance, usable fuel rates and payload remain unknown where exact evidence is unavailable. The eight optional ground profiles distinguish formation types and preserve period evidence independently of active values. Only two provisional road defaults are configured. None is assigned to an OOB formation. [Aircraft evidence](source/aircraft-characteristics.json) · [Ground profiles](source/ground-mobility.json)

The 1944 handbook's road figures describe level roads and short hourly rests. Its ration scales distinguish ordinary field, special and reserve provisions. Its estimates do not establish personnel consumption, vehicle fuel or forage at a specific 1941 site. Use a single inventory on an abstract formation, or inventories on directly modeled component units where ownership is known. Avoid charging a derived aggregate alongside those components. [US War Department, TM-E 30-480, chapter VIII](https://ibiblio.org/hyperwar/Japan/IJA/HB/HB-8.html)

## Owner decisions

1. Confirm which commands and special transport units the Southern and GHQ aircraft reports cover, and resolve the row 7 category annotation. Keep 1,322 and 1,509 in use as distinct reported figures until then.
2. Adjudicate the repeated HQ vehicle breakdown and the row-specific artillery and vehicle discrepancies. Supply missing direct personnel and aircraft composition when documented.
3. Verify physical links inferred from source layout, and resolve the 124th Regiment loan and provisional base aliases. Prioritize exact coordinates and runway evidence for bases used in planned flights.
4. Confirm aviation readiness and the applicability of each ground profile. Present aircraft, vehicles, armament and animals are source quantities. No operational aircraft counts or resource stocks are assumed from them.
5. Approve game-specific movement and supply rates only after deciding which historical evidence and operating conditions apply. Authoritative railway use also requires route, infrastructure and unit eligibility evidence.

## Acceptance tests on the actual scenario

`tests/unit/japan-acceptance.test.ts` parses the committed scenario and runs domain operations on in-memory copies. It never writes the source file and checks that every record's source rows are unchanged after each destructive step. It covers loading and validation, hierarchy browsing, hosted aviation, physical detachment and reattachment with clock continuity, ground movement preparation, air mission preparation, split versus combined regional advancement, resource inspection, repository save and reopen, branching, export and import.

`tests/browser/japan-acceptance.spec.ts` opens the built-in scenario at `/japan1941`, duplicates it and works only in the copy. It covers hierarchy search, locating a unit, dense counter selection through the stack list, campaign advancement, undo and redo, reload from IndexedDB, export and reimport.

## Missing data that blocks valid operational execution

The tests record these gaps rather than filling them:

- **No geographical features.** The scenario has no road, railway or sea-lane layers. Road and railway legs therefore fail with `trace-required`, and railway movement cannot be executed until railway lines are digitized. Off-road and open-water legs can be prepared.
- **No mobility profile assignments.** No ground unit references a mobility profile, so a scheduled march departs and then waits for an administrator to approve a provisional speed. The eight provisional profiles stay unassigned until the owner approves them.
- **No terrain coverage for the theatre.** Land cover is unknown outside the bundled pilot areas, so every interval needs an approved provisional speed even with a profile.
- **Aircraft cruise speed.** Twenty of the 22 templates have no sourced cruise speed. A mission fails validation until the administrator enters a mission speed. Operational aircraft counts remain unknown and are reported as warnings. Aircraft no longer carry a runway requirement; runway length stays an airfield characteristic.
- **No resource inventories.** No record holds fuel, supplies or aviation fuel. Advancement consumes nothing, and the resource panel shows no rows rather than inventing stocks.

## Benchmarks

Measured on an Apple M5 with Node 24.22.3 and Chromium from Playwright 1.52. Values are single runs and vary by about 20%.

| Operation (Node, 832 records) | Time |
| --- | ---: |
| Parse and validate the 2.9 MB scenario | 20 ms |
| Military validation | 1.3 ms |
| Resolve all positions | 0.2 ms |
| Administrative hierarchy for all roots | 0.3 ms |
| Map representation, strategic zoom 4 (286 counters) | 1.2 ms |
| Map representation, detailed zoom 10 with individual detail (747 counters) | 0.8 ms |
| Stack grouping (largest stack: 18) | 0.3 ms |
| Record edit with journal entry | 2.2 ms |
| Route assessment, 80 km | 4.8 ms |
| Air mission plan and validation | 2.2 ms |
| IndexedDB first save / edit save / reopen | 154 / 2 / 20 ms |
| Export / import | 5 / 19 ms |
| Peak process RSS | 347 MiB |

Six-hour advancement of all regions, after departures and approved benchmark-only speeds:

| Active formations | Departure step (2 h) | Preview (6 h) | Commit |
| ---: | ---: | ---: | ---: |
| 0 | 16 ms | 13 ms | 11 ms |
| 10 | 27 ms | 20 ms | 19 ms |
| 50 | 113 ms | 47 ms | 46 ms |
| 100 | 320 ms | 80 ms | 80 ms |

The same machine ran the fictional campaign benchmark at 330–370 ms for a 100-formation preview with fixture terrain. The Japan scenario is not slower per formation. Its cost is dominated by the route sampling that fixture terrain adds in the fictional case.

| Browser step (Chromium) | Time |
| --- | ---: |
| Open `/japan1941` and save locally | 770–940 ms |
| Find a record in the hierarchy | 45–55 ms |
| Locate, animate to zoom 6 and resolve a stack click | about 1,050 ms, mostly the map animation |
| Select a unit from an 18-counter stack | about 40 ms |
| Reload from IndexedDB | 170–380 ms |
| Export / reimport | 100–330 / 470–540 ms |
| JavaScript heap after the run | 180–190 MiB |

No bottleneck justified an optimization. Reproduce with `pnpm exec vitest run tools/benchmark-japan.test.ts` and the Japan browser test.

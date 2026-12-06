# Military characteristics research specification

Generated from scenario **Japan OOB — December 8, 1941 (source draft)** (`japan-oob-1941-12-08`, campaign date 1941-12-08, 2202 military records, fingerprint `2tw8-hnytc`, characteristic dictionary revision 4). Do not edit by hand: regenerate with `pnpm research:pack`.

## Purpose

Separate research sessions supply historical characteristics for the military types used by Pacific Atlas. The application imports the results into a versioned reference catalog and administrators apply them to scenarios. The software does not need every value: return only what the sources support.

## Rules for research sessions

1. Work from one inventory file. Each item names an existing scenario type, class, group or site, with a stable `inventoryId` and a suggested `catalogId`.
2. Return one dataset file in the `pacific-atlas-research` format, version 1, with `"dictionaryRevision": 4`, as JSON (`schemas/research-dataset.v1.schema.json`) or as CSV observation rows (`examples/observations.example.csv`) plus a source table (`examples/sources.example.csv`).
3. Keep the suggested `catalogId` when the item is one exact type. Define a more exact ID when it is not, and list the inventory items it identifies in `inventoryIds`. Catalog IDs are lowercase segments separated by colons and start with the entity type, for example `aircraft:ki-43-i`.
4. Never merge distinct variants or classes because their names are similar. Use a separate entry with `variantOf`.
5. Every value is an observation with a `valueStatus`: `Reported`, `Estimate`, `Unknown`, `Not applicable`. Unknown values use `"valueStatus": "Unknown"` and `"value": null`. Never write 0 for an unknown value. Omit characteristics you did not research.
6. `Reported` values cite at least one source by ID. `Estimate` values explain their basis in `note`. Confidence is one of `High`, `Medium`, `Low`.
7. When sources disagree, give one observation per source. Do not average them. The administrator chooses during import.
8. Give the unit for every numeric value. Accepted units are listed below; values are converted to the canonical unit on import and the original is preserved.
9. State operating conditions (speed, altitude, load, external tank configuration) in `conditions` and the period a value applies to in `applicableFrom` and `applicableTo`. Give one observation per external tank configuration, payload or measurement condition; never merge them.
10. Identification status is one of `Exact`, `Probable`, `Generic`, `Unidentified`. Source kinds are `Primary`, `Official`, `Reference work`, `Secondary`, `Online`, `Other`.
11. Do not supply gameplay rules (listed at the end). They are configured by the project owner.
12. Add notes explaining limitations of the evidence. Observations that are not simulation parameters are still preserved as evidence.

## Inventories

| Entity type | Inventory | Items | Breakdown |
| --- | --- | --- | --- |
| Aircraft type or variant | `inventories/aircraft.json` | 73 | 73 type |
| Ship class | `inventories/ship-class.json` | 159 | 44 class, 115 unclassified ship |
| Ground formation template | `inventories/ground-formation.json` | 90 | 90 formation group |
| Equipment type | `inventories/equipment.json` | 184 | 168 source description, 16 category |
| Mobility profile category | `inventories/mobility-category.json` | 8 | 8 profile |
| Installation or installation category | `inventories/installation.json` | 82 | 81 site, 1 category |
| Resource and consumption category | `inventories/resource.json` | 5 | 5 resource |

Each inventory item lists the factions that use it, the scenario records it represents, usage counts and examples, the characteristics already populated in the scenario, and which of those are provisional gameplay values. Provisional values are not historical and may be replaced.

## Characteristics by entity type

### Aircraft type or variant (`aircraft`)

Applied to scenario template kind: `aircraft-type`.

Identify the exact type and variant in service with each listed faction on the campaign date. Where the source name is generic ("Misc. Aircraft") or plural ("Bristol Blenheim IVs"), record identification `Generic` or `Probable` and explain. Give separate entries for distinct variants and link them with `variantOf`. Never derive combat radius from range: report it as `Unknown` when no documented radius exists. `fuelCapacityLitres` is internal fuel only. External tanks use `externalFuelCapacityLitres` (the tanks alone), `externalFuelRangeKm` and `externalFuelCombatRadiusKm` (absolute distances with the tanks, not increments), each with `conditions.externalFuel` naming the tank configuration; give one observation per configuration. `passengerCapacity` (excluding crew), `cargoCapacityKg` and `payloadKg` are separate figures: never combine or derive one from another. Reconnaissance types use the standard range and combat radius. Runway requirements are not requested for aircraft. Fuel consumption is a curve: one `fuelConsumptionLitresPerHour` observation per documented speed with `conditions.speedKnots`.

| Field | Meaning | Type | Unit (accepted) | Required | Valid range | Entity types | Used by simulation | Unknown | Nature |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `manufacturer` | Manufacturer or design bureau. | text | — | Optional | Non-empty text | aircraft | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `role` | Primary operational role, e.g. fighter, light bomber, reconnaissance, transport, trainer. | text | — | Optional | Non-empty text | aircraft | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `crew` | Normal crew complement (aircraft) or complement (ship). | integer | persons | Optional | 0 to 5000 persons | aircraft, ship-class | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `maximumKnots` | Maximum level speed. State the altitude in conditions for aircraft. | number | kn, km/h, mph | Optional | 0 to 500 kn | aircraft, ship-class | Yes (`specs.maximumKnots`) | valueStatus `Unknown`, value `null` | Historical characteristic |
| `cruisingKnots` | Normal cruising speed. Aircraft: economical cruise used for mission timing. Ships: cruising speed for the endurance figure. | number | kn, km/h, mph | Required for air mission planning | 0 to 400 kn | aircraft, ship-class | Yes (`specs.cruisingKnots`) | valueStatus `Unknown`, value `null` | Historical characteristic |
| `ferryKm` | Maximum one-way range without combat load on internal fuel only. Ranges with external tanks are externalFuelRangeKm. | number | km, nmi, mi, m | Required for air mission planning | 0 to 20000 km | aircraft | Yes (`specs.ferryKm`) | valueStatus `Unknown`, value `null` | Historical characteristic |
| `rangeKm` | Documented normal range with typical load. Kept as evidence; the simulation uses combat radius and ferry range. | number | km, nmi, mi, m | Optional | 0 to 20000 km | aircraft | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `combatRadiusKm` | Documented operational radius for a typical mission on internal fuel. Never derive it from range; report Unknown instead. Reconnaissance missions also use this radius. | number | km, nmi, mi, m | Required for air mission planning | 0 to 10000 km | aircraft | Yes (`specs.combatRadiusKm`) | valueStatus `Unknown`, value `null` | Historical characteristic |
| `enduranceHours` | Maximum flight time at economical cruise. | number | h, min | Required for air mission planning | 0 to 72 h | aircraft | Yes (`specs.enduranceHours`) | valueStatus `Unknown`, value `null` | Historical characteristic |
| `payloadKg` | Normal bomb or mission load. State maximum overload loads as a separate observation with conditions. Freight and passengers are separate characteristics and are never combined with payload. | number | kg, t, lb | Optional | 0 to 20000 kg | aircraft | Yes (`specs.payloadKg`) | valueStatus `Unknown`, value `null` | Historical characteristic |
| `fuelCapacityLitres` | Internal fuel only, per aircraft. Never include external tanks: report them as externalFuelCapacityLitres. | number | L, US gal, imp gal | Required for fuel consumption | 0 to 50000 L | aircraft | Yes (`specs.fuelCapacityLitres`) | valueStatus `Unknown`, value `null` | Historical characteristic |
| `fuelConsumptionLitresPerHour` | Fuel used per aircraft per hour at the speed given in conditions.speedKnots. Several observations form a speed curve. | number | L/h, US gal/h, imp gal/h | Required for fuel consumption | 0 to 10000 L/h | aircraft | Yes (`specs.fuelProfile`) | valueStatus `Unknown`, value `null` | Historical characteristic |
| `externalFuelCapacityLitres` | Total additional fuel carried in external tanks, excluding internal fuel, for the configuration named in conditions.externalFuel. One observation per configuration. | number | L, US gal, imp gal | Optional | 0 to 50000 L | aircraft | Yes (`specs.externalFuelCapacityLitres`) | valueStatus `Unknown`, value `null` | Historical characteristic |
| `externalFuelRangeKm` | Total published flight range with the external fuel configuration named in conditions.externalFuel. An absolute distance, not an increment over the internal range. | number | km, nmi, mi, m | Optional | 0 to 20000 km | aircraft | Yes (`specs.externalFuelRangeKm`) | valueStatus `Unknown`, value `null` | Historical characteristic |
| `externalFuelCombatRadiusKm` | Documented combat radius with the external fuel configuration named in conditions.externalFuel. An absolute distance. Never derive it from a range; report Unknown instead. | number | km, nmi, mi, m | Optional | 0 to 10000 km | aircraft | Yes (`specs.externalFuelCombatRadiusKm`) | valueStatus `Unknown`, value `null` | Historical characteristic |
| `passengerCapacity` | Passengers or troops carried, excluding crew. Not combined with cargo capacity or payload. | integer | persons | Optional | 0 to 500 persons | aircraft | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `cargoCapacityKg` | Documented freight carrying capacity. Not combined with passenger capacity or payload. | number | kg, t, lb | Optional | 0 to 50000 kg | aircraft | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `seaplane` | Floatplane or flying boat. Seaplanes operate from ships with seaplane capacity; carrierCapable describes flight-deck operation. | boolean | — | Required for airfield and carrier operations | true or false | aircraft | Yes (`specs.seaplane`) | valueStatus `Unknown`, value `null` | Historical characteristic |
| `carrierCapable` | Aircraft: can operate from aircraft carriers. Ship class: conventional flight-deck launch and recovery. Seaplane capacity does not imply it. | boolean | — | Required for airfield and carrier operations | true or false | aircraft, ship-class | Yes (`specs.carrierCapable`) | valueStatus `Unknown`, value `null` | Historical characteristic |
| `serviceCeilingMeters` | Service ceiling. Evidence only. | number | m, ft, yd, km | Optional | 0 to 20000 m | aircraft | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `armamentNotes` | Defensive and offensive armament, as text. | text | — | Optional | Non-empty text | aircraft, ship-class | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `availableOn` | Date the type or class entered operational service with the faction. | date | — | Optional | YYYY-MM-DD | aircraft | Yes (`specs.availableOn`) | valueStatus `Unknown`, value `null` | Historical characteristic |

### Ship class (`ship-class`)

Applied to scenario template kind: `ship-class`.

Items with scope `Class` are classes already used by the scenario. Items with scope `Unclassified ship` are individual ships without a class: identify the class of each ship, give that class an entry, and list the ship inventory IDs in the entry's `inventoryIds`. Fuel consumption is a curve: one `fuelConsumptionTonnesPerHour` observation per documented speed. Endurance figures (`enduranceNmi` at a speed) are kept as evidence. `standardTonnes` is the historical standard displacement (fully equipped, without fuel and reserve feed water); full load displacement is no longer requested. Fuel type is no longer requested: naval propulsion uses one unified fuel resource. Report `aircraftCapacity` (conventional aircraft) and `seaplaneCapacity` separately; seaplanes do not make a ship `carrierCapable`. `fuelCapacityTonnes` is propulsion fuel, `tankerCapacityTonnes` is transferable fuel cargo and `aviationFuelCapacityLitres` is fuel for embarked aircraft: never combine them. `cargoTonnes` (mass) and `cargoVolumeM3` (volume) are independent. `troopCapacity` excludes the crew. `commissioningDate` for a class is the commissioning date of its first vessel; give individual ship dates only in notes or as separate ship research. All capacities describe the design, never the load carried on the campaign date.

| Field | Meaning | Type | Unit (accepted) | Required | Valid range | Entity types | Used by simulation | Unknown | Nature |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `crew` | Normal crew complement (aircraft) or complement (ship). | integer | persons | Optional | 0 to 5000 persons | aircraft, ship-class | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `maximumKnots` | Maximum level speed. State the altitude in conditions for aircraft. | number | kn, km/h, mph | Required for naval movement | 0 to 500 kn | aircraft, ship-class | Yes (`specs.maximumKnots`) | valueStatus `Unknown`, value `null` | Historical characteristic |
| `cruisingKnots` | Normal cruising speed. Aircraft: economical cruise used for mission timing. Ships: cruising speed for the endurance figure. | number | kn, km/h, mph | Required for naval movement | 0 to 400 kn | aircraft, ship-class | Yes (`specs.cruisingKnots`) | valueStatus `Unknown`, value `null` | Historical characteristic |
| `carrierCapable` | Aircraft: can operate from aircraft carriers. Ship class: conventional flight-deck launch and recovery. Seaplane capacity does not imply it. | boolean | — | Required for airfield and carrier operations | true or false | aircraft, ship-class | Yes (`specs.carrierCapable`) | valueStatus `Unknown`, value `null` | Historical characteristic |
| `armamentNotes` | Defensive and offensive armament, as text. | text | — | Optional | Non-empty text | aircraft, ship-class | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `category` | Hull classification such as BB, CV, CA, CL, DD, SS, AV, AO. Equipment: equipment category. | text | — | Optional | Non-empty text | ship-class, equipment | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `standardTonnes` | Standard displacement in its historical (Washington Treaty) definition: fully manned and equipped, without fuel and reserve feed water. Give other loadings only in notes. | number | t, long ton, short ton, kg | Optional | 0 to 100000 t | ship-class | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `fuelCapacityTonnes` | Propulsion fuel (bunker) capacity at full load. Not tanker cargo and not aviation fuel. | number | t, long ton, short ton, kg | Required for fuel consumption | 0 to 20000 t | ship-class | Yes (`specs.fuelCapacityTonnes`) | valueStatus `Unknown`, value `null` | Historical characteristic |
| `enduranceNmi` | Documented range at the speed given in conditions.speedKnots. Evidence; several observations help build the fuel curve. | number | nmi, km | Optional | 0 to 50000 nmi | ship-class | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `fuelConsumptionTonnesPerHour` | Fuel burned per hour at conditions.speedKnots. Several observations form the fuel curve used by naval movement. | number | t/h, t/day | Required for fuel consumption | 0 to 100 t/h | ship-class | Yes (`specs.fuelProfile`) | valueStatus `Unknown`, value `null` | Historical characteristic |
| `aircraftCapacity` | Aircraft normally embarked (ship) or accommodated (installation). For ships, conventional aircraft only: seaplanes are seaplaneCapacity. | integer | aircraft | Required for airfield and carrier operations | 0 to 500 aircraft | ship-class, installation | Yes (`specs.aircraftCapacity`) | valueStatus `Unknown`, value `null` | Historical characteristic |
| `cargoTonnes` | Cargo mass capacity. Independent of cargo volume; troops are troopCapacity. | number | t, long ton, short ton, kg | Optional | 0 to 100000 t | ship-class | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `lengthOverallMeters` | Length overall. | number | m, ft, yd, km | Optional | 0 to 500 m | ship-class | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `seaplaneCapacity` | Seaplanes carried. Independent of aircraftCapacity and of carrierCapable. | integer | aircraft | Optional | 0 to 100 aircraft | ship-class | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `aviationFuelCapacityLitres` | Aviation fuel stowage for embarked aircraft. Not propulsion fuel. A capacity, not the current inventory. | number | L, US gal, imp gal | Optional | 0 to 5000000 L | ship-class | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `troopCapacity` | Troops carried, excluding the ship's own crew. | integer | persons | Optional | 0 to 20000 persons | ship-class | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `cargoVolumeM3` | Cargo volume capacity. Independent of cargo mass. | number | m3, cu ft | Optional | 0 to 200000 m3 | ship-class | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `tankerCapacityTonnes` | Transferable fuel cargo (oilers and tankers). Not propulsion fuel. A capacity, not the current inventory. | number | t, long ton, short ton, kg | Optional | 0 to 100000 t | ship-class | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `commissioningDate` | Class: commissioning date of the first vessel of the class. Individual ships may override it in the scenario. | date | — | Optional | YYYY-MM-DD | ship-class | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `armor` | Belt and deck armor, as text. | text | — | Optional | Non-empty text | ship-class | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `sensors` | Radar and sonar fitted at the date, as text. | text | — | Optional | Non-empty text | ship-class | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |

### Ground formation template (`ground-formation`)

Applied to scenario template kind: `ground-template`.

Items are groups of formations with the same faction, echelon, role and source type code (for Japan, the "Type" column of the source sheet). Define one entry per documented table of organization that applies, and list the groups it covers in `inventoryIds`. Authorized equipment uses one `authorizedEquipment` observation per equipment type with `conditions.equipmentId` naming an equipment entry. Do not adjust reported unit strengths: they are scenario data.

| Field | Meaning | Type | Unit (accepted) | Required | Valid range | Entity types | Used by simulation | Unknown | Nature |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `echelon` | Formation level: Army, Division, Brigade, Regiment, Battalion, Group. | text | — | Optional | Non-empty text | ground-formation | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `authorizedPersonnel` | Table of organization strength. | integer | persons | Required for statistics | 0 to 2000000 persons | ground-formation | Yes (`strength.authorized`) | valueStatus `Unknown`, value `null` | Historical characteristic |
| `authorizedEquipment` | Authorized equipment of one type. Give the equipment catalog ID in conditions.equipmentId; one observation per equipment type. | integer | items | Optional | 0 to 1000000 items | ground-formation | Yes (`equipment`) | valueStatus `Unknown`, value `null` | Historical characteristic |
| `roadMarchKmPerDay` | Documented daily road march. Evidence for mobility rules; not applied directly. | number | km/day, mi/day | Optional | 0 to 1000 km/day | ground-formation, mobility-category | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `roadSpeedKmh` | Documented march or convoy speed on roads. Evidence for mobility rules; not applied directly. | number | km/h, mph | Optional | 0 to 200 km/h | ground-formation, mobility-category, equipment | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `formationTonnesPerDay` | Documented daily supply requirement for a formation template (conditions.formationId) and activity (conditions.activity). | number | t/day, long ton/day, short ton/day | Optional | 0 to 100000 t/day | resource, ground-formation | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |

### Equipment type (`equipment`)

Applied to scenario template kind: `equipment-type`.

Items with scope `Source description` are the textual breakdowns in the order of battle ("x36 75mm Guns"). Identify the exact model where the source context allows and define one entry per model (for example `equipment:type-38-75mm-field-gun`), listing every description it identifies in `inventoryIds`. Spelling variants are listed separately on purpose and must be matched explicitly. Category items (Artillery, Armor, Vehicles, Animals) are aggregates and need no characteristics.

| Field | Meaning | Type | Unit (accepted) | Required | Valid range | Entity types | Used by simulation | Unknown | Nature |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `category` | Hull classification such as BB, CV, CA, CL, DD, SS, AV, AO. Equipment: equipment category. | text | — | Optional | Non-empty text | ship-class, equipment | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `roadSpeedKmh` | Documented march or convoy speed on roads. Evidence for mobility rules; not applied directly. | number | km/h, mph | Optional | 0 to 200 km/h | ground-formation, mobility-category, equipment | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `offRoadSpeedKmh` | Documented cross-country speed. Evidence only. | number | km/h, mph | Optional | 0 to 200 km/h | mobility-category, equipment | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `massKg` | Combat or travelling mass of one item. | number | kg, t, lb | Optional | 0 to 500000 kg | equipment | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `calibreMm` | Gun calibre. | number | mm, in, cm | Optional | 0 to 1000 mm | equipment | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `equipmentCrew` | Crew or detachment per item. | integer | persons | Optional | 0 to 100 persons | equipment | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `traction` | How the item moves. | enum | — | Optional | One of: Tracked, Half-tracked, Wheeled, Towed, Animal-drawn, Pack, Man-portable, Other | equipment | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `vehicleFuelLitresPer100Km` | Road fuel consumption of one vehicle. Evidence for consumption rules; not applied directly. | number | L/100 km, km/L | Optional | 0 to 2000 L/100 km | equipment | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `vehicleFuelCapacityLitres` | Fuel tank capacity of one vehicle. | number | L, US gal, imp gal | Optional | 0 to 5000 L | equipment | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `vehicleRangeKm` | Road range of one vehicle on internal fuel. | number | km, nmi, mi, m | Optional | 0 to 5000 km | equipment | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |

### Mobility profile category (`mobility-category`)

Applied to scenario template kind: reference only (evidence for gameplay configuration).

Mobility profile values are gameplay rules and are not requested. Supply documented march and convoy performance for each category (`roadMarchKmPerDay`, `roadSpeedKmh`, `offRoadSpeedKmh`) with conditions such as season, road class and formation size.

| Field | Meaning | Type | Unit (accepted) | Required | Valid range | Entity types | Used by simulation | Unknown | Nature |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `roadMarchKmPerDay` | Documented daily road march. Evidence for mobility rules; not applied directly. | number | km/day, mi/day | Optional | 0 to 1000 km/day | ground-formation, mobility-category | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `roadSpeedKmh` | Documented march or convoy speed on roads. Evidence for mobility rules; not applied directly. | number | km/h, mph | Optional | 0 to 200 km/h | ground-formation, mobility-category, equipment | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `offRoadSpeedKmh` | Documented cross-country speed. Evidence only. | number | km/h, mph | Optional | 0 to 200 km/h | mobility-category, equipment | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |

### Installation or installation category (`installation`)

Applied to scenario template kind: `capability-template`.

Items with scope `Site` are individual installations. Confirm the historical site in `identification` and report runway length, width and surface at the campaign date. Aircraft capacity is optional. Launch and recovery rates are gameplay rules and are not requested.

| Field | Meaning | Type | Unit (accepted) | Required | Valid range | Entity types | Used by simulation | Unknown | Nature |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `aircraftCapacity` | Aircraft normally embarked (ship) or accommodated (installation). For ships, conventional aircraft only: seaplanes are seaplaneCapacity. | integer | aircraft | Required for airfield and carrier operations | 0 to 500 aircraft | ship-class, installation | Yes (`specs.aircraftCapacity`) | valueStatus `Unknown`, value `null` | Historical characteristic |
| `runwayMeters` | Longest usable runway or landing strip at the date. | number | m, ft, yd, km | Required for airfield and carrier operations | 0 to 5000 m | installation | Yes (`capability.runwayMeters`) | valueStatus `Unknown`, value `null` | Historical characteristic |
| `runwayWidthMeters` | Width of the longest runway. Evidence only. | number | m, ft, yd, km | Optional | 0 to 1000 m | installation | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `runwaySurface` | Surface of the main runway, e.g. grass, gravel, concrete. | text | — | Optional | Non-empty text | installation | Yes (`capability.runwaySurface`) | valueStatus `Unknown`, value `null` | Historical characteristic |
| `berths` | Ship berths at a port. | integer | berths | Optional | 0 to 1000 berths | installation | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `storageTonnes` | Fuel or supply storage capacity. Name the resource in conditions.resourceId. | number | t, long ton, short ton, kg | Optional | 0 to 10000000 t | installation | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |

### Resource and consumption category (`resource`)

Applied to scenario template kind: reference only (evidence for gameplay configuration).

Report documented consumption evidence only: daily ration and supply requirements per person, forage per animal, liquid fuel density, and daily formation requirements with the formation and activity in conditions. Consumption rules used by the simulation are gameplay rules configured later from this evidence.

| Field | Meaning | Type | Unit (accepted) | Required | Valid range | Entity types | Used by simulation | Unknown | Nature |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `perCapitaKgPerDay` | Documented daily ration or supply requirement per person. Evidence for consumption rules. | number | kg/person/day, lb/person/day | Optional | 0 to 100 kg/person/day | resource | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `perAnimalKgPerDay` | Documented daily forage per animal. | number | kg/animal/day, lb/animal/day | Optional | 0 to 100 kg/animal/day | resource | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `densityKgPerLitre` | Density of a liquid resource. Evidence only; the simulation never converts mass into volume. | number | kg/L | Optional | 0 to 5 kg/L | resource | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |
| `formationTonnesPerDay` | Documented daily supply requirement for a formation template (conditions.formationId) and activity (conditions.activity). | number | t/day, long ton/day, short ton/day | Optional | 0 to 100000 t/day | resource, ground-formation | No — evidence only | valueStatus `Unknown`, value `null` | Historical characteristic |

## Gameplay rules (not requested from research)

| Field | Meaning | Type | Unit (accepted) | Required | Valid range | Entity types | Used by simulation | Unknown | Nature |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `reserveMinutes` | Required fuel reserve on return. Gameplay rule set by the administrator. | number | min | Optional | 0 to 600 min | aircraft | Yes | valueStatus `Unknown`, value `null` | Gameplay rule |
| `availabilityPercent` | Share of present aircraft assumed operational. Gameplay rule. | number | % | Optional | 0 to 100 % | aircraft | No — evidence only | valueStatus `Unknown`, value `null` | Gameplay rule |
| `launchPerHour` | Aircraft launched per hour. Gameplay rule abstracting deck or field handling. | number | aircraft/h | Optional | 0 to 500 aircraft/h | ship-class, installation | Yes | valueStatus `Unknown`, value `null` | Gameplay rule |
| `recoveryPerHour` | Aircraft recovered per hour. Gameplay rule. | number | aircraft/h | Optional | 0 to 500 aircraft/h | ship-class, installation | Yes | valueStatus `Unknown`, value `null` | Gameplay rule |
| `roadMetersPerHour` | Planning rate on roads. Gameplay rule derived from documented evidence. | number | m/h | Required for ground movement | 0 to 200000 m/h | mobility-category | Yes | valueStatus `Unknown`, value `null` | Gameplay rule |
| `offRoadMetersPerHour` | Planning rate off roads. Gameplay rule. | number | m/h | Required for ground movement | 0 to 200000 m/h | mobility-category | Yes | valueStatus `Unknown`, value `null` | Gameplay rule |
| `terrainModifiers` | Speed multipliers by land cover. Gameplay rule. | number | — | Required for ground movement | 0 to 10 | mobility-category | Yes | valueStatus `Unknown`, value `null` | Gameplay rule |
| `dutyCycle` | Share of each day spent moving. Gameplay rule. | number | — | Optional | 0 to 1 | mobility-category | Yes | valueStatus `Unknown`, value `null` | Gameplay rule |
| `railwayMetersPerHour` | Railway transport rate. Gameplay rule. | number | m/h | Required for railway transportation | 0 to 200000 m/h | mobility-category | Yes | valueStatus `Unknown`, value `null` | Gameplay rule |
| `loadingSeconds` | Railway loading and unloading delays. Gameplay rule. | number | s | Required for railway transportation | 0 to 1000000 s | mobility-category | Yes | valueStatus `Unknown`, value `null` | Gameplay rule |
| `consumptionRules` | Per-hour and per-kilometre consumption by activity on templates and entities. Gameplay rule. | number | — | Required for supply consumption | 0 to ∞ | resource, ground-formation | Yes | valueStatus `Unknown`, value `null` | Gameplay rule |

## Retired characteristics (not requested)

- `minimumRunwayMeters`: Retired: aircraft have no runway requirement in this model. Runway length is an installation characteristic. Older observations are kept as evidence.
- `reconnaissanceRangeKm`: Retired: reconnaissance missions use the standard range and combat radius. Older observations are kept as evidence.
- `fullLoadTonnes`: Retired: standard displacement is sufficient. Older observations are kept as evidence.
- `fuelType`: Retired: naval propulsion uses one unified ship fuel resource. Older observations are kept as evidence.

The importer still accepts observations of retired characteristics, with a warning, and keeps them as archival evidence. They are never applied to scenarios.

## Record format

A dataset holds `sources` and `entries`. Each entry has `catalogId`, `entityType`, `name`, optional `variant`, `variantOf`, `nationality`, `aliases`, `inventoryIds`, `identification`, `observations` and `notes`. Each observation has `characteristic`, `value`, `unit`, `valueStatus`, optional `minimum` and `maximum`, `conditions`, `applicableFrom`, `applicableTo`, `sourceIds`, `confidence` and `note`.

CSV columns: `catalogId`, `entityType`, `name`, `variant`, `variantOf`, `nationality`, `aliases`, `inventoryIds`, `identification`, `characteristic`, `value`, `unit`, `valueStatus`, `minimum`, `maximum`, `speedKnots`, `altitudeMeters`, `load`, `equipmentId`, `resourceId`, `formationId`, `activity`, `externalFuel`, `conditions`, `applicableFrom`, `applicableTo`, `sourceIds`, `confidence`, `note`. Lists use semicolons. An empty `value` cell is null.

See `examples/` for complete fictional examples. The values in the examples are invented and must not be used.

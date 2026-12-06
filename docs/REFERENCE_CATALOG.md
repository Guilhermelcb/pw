# Reference catalog and research import

The reference catalog holds historical characteristics of aircraft types, ship classes, ground formations, equipment, installations, mobility categories and resources. It is separate from gameplay rules and from campaign state:

| Layer | Where it lives | Example |
| --- | --- | --- |
| Historical characteristics | Reference catalog (`pacific-atlas-catalog`), browser database `pacific-atlas-catalogs` | Maximum speed 33 kn, Reported |
| Gameplay rules | Gameplay packages and movement modes (`additional.gameplay`) | Speed multiplier, provisional ranges |
| Campaign state | Scenario records | Quantity, damage, position, organization |
| Scenario override | Template value kept on application, listed in `additional.catalog.overrides` | Umpire-set speed for one campaign |

Code lives in `packages/domain/catalog/`. The persistence layer is `packages/persistence/catalogs.ts`. The interface is **Military → Reference catalog** and **Military → Data completeness** in local mode, and **Administration → Reference catalog** in shared mode.

## Research pack

`pnpm research:pack` regenerates `docs/research/` from the joint scenario `scenarios/japan-oob/japan-1941-12-08.scenario.json`:

- `RESEARCH_SPECIFICATION.md`: the instructions for researchers, the field documentation, the value statuses and the source rules.
- `briefs/<type>.md`: one brief per entity type, with the characteristic table and the inventory.
- `inventories/<type>.json` and `.csv`: every item to research, with a stable inventory ID (`inv:…`), a suggested catalog ID, the scenario records it covers and their source references.
- `schemas/research-dataset.v1.schema.json` (JSON Schema draft 2020-12) and `schemas/characteristics.json` (the characteristic dictionary).
- `examples/`: a fictional dataset in JSON and CSV. It is not historical data.

The pack is regenerated, never hand-edited. The inventories are stable for a given scenario fingerprint, which is written in each file.

## Research format

`pacific-atlas-research` version 1. A dataset holds sources and entries; each entry holds observations.

- Each observation names one characteristic from the dictionary, a value, a unit, a `valueStatus` and a confidence.
- `valueStatus` is Reported, Estimate, Unknown or Not applicable. **Unknown is `null`, never 0.** A Reported value must cite a source. Missing characteristics are absent; they are never defaulted.
- Units are converted to the canonical unit of the characteristic. Unknown units are refused.
- Speed-dependent values (fuel consumption curves) carry `conditions.speedKnots`.
- External fuel values (`externalFuelCapacityLitres`, `externalFuelRangeKm`, `externalFuelCombatRadiusKm`) carry `conditions.externalFuel` naming the tank configuration, one observation per configuration. Applying a catalog writes one consistent configuration to the template.
- Retired characteristics (`minimumRunwayMeters`, `reconnaissanceRangeKm`, `fullLoadTonnes`, `fuelType`) are accepted with a warning and kept as evidence only.
- Datasets may state `dictionaryRevision` (currently 3). An older revision imports with a warning; a newer one is refused.
- Gameplay fields (multipliers, rule toggles) are refused: the format holds historical characteristics only.
- CSV uses the columns in `csvColumns` (one observation per row). It is read into the same structure and validated the same way.

## Import workflow

1. **Validate**: schema, units, statuses and sources. Errors block; warnings are shown.
2. **Match** by catalog ID only. A new entry whose name, alias or inventory reference coincides with a different existing entry is flagged **Ambiguous** and blocks commit until the administrator chooses to link it to that entry or keep it separate. Similar names are never merged automatically.
3. **Preview** every added entry, changed value and conflict.
4. **Choose a strategy**: Add only, Upgrade (default: Unknown is filled and an Estimate is replaced by a Reported value; every other change is a conflict), Overwrite (requires explicit approval), or Evidence only (keeps observations without changing values).
5. **Commit** atomically. The catalog version increments, the import is recorded with its dataset ID, sources, strategy, actor, reason and fingerprint, and every observation is retained even when it was not selected.
6. **Revert** restores the values a given import changed and records the revert as a new catalog version. A value edited after that import blocks the revert and is reported.

Saving uses optimistic concurrency (`expectedVersion`), so two tabs cannot overwrite each other.

## Applying to a scenario

Catalog updates never change a campaign by themselves. **Apply to scenario** previews per template and characteristic:

- **Set** / **Replace provisional** / **Update**: the catalog value is written to the template, and its provisional marker is removed.
- **Keep override**: a scenario override wins.
- **Keep scenario value**: a non-provisional scenario value differs; it is kept unless the administrator chooses to replace scenario values.
- **Not applicable** / **Unchanged**.

Templates are linked by `additional.catalog` (`entryId`, version, applied values). Applying changes templates only, so quantities, damage, positions and organization are preserved. Orders, executions and air missions whose subject uses an affected template are listed in the preview; movement orders become `stale-subject` through the template revision and must be reassessed, and air missions get a diagnostic. Every application is one journal event (`Template modification`) and can be reversed from the change history. Identified ships without a class can receive a catalog ship class; ships that already have a class must be linked explicitly.

In shared mode the browser keeps the catalog and sends only the selected entries to the server operation `catalog.apply`.

## Completeness

**Data completeness** reports, per record and simulation use (ground movement, railway transportation, naval movement, fuel consumption, airfield and carrier operations, air mission planning), whether the data is Complete, Provisional, Partial, Unknown or Blocked. Filters cover faction, entity type, template, use and state. Each row opens its record or template.

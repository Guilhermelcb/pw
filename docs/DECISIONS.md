# Implementation decisions

Use MapLibre interactions and draggable vertex markers for editing. They preserve multipart structures and interior rings in a single authoritative feature model. Domain operations are independent of the renderer.

Bundle generalized physical geography so a first run needs no key or external tile endpoint. Register larger historical rasters by URL. Keep field-level source metadata in scenario properties.

The standard development path uses Vite and strict TypeScript. A second offline build transpiles identical application sources against versioned local browser distributions. It adds a standalone HTML entry point and embeds third-party notices. Generated outputs are reproducible from the project contents with TypeScript installed.

## Movement order identity and trace dependencies

Store waypoints, transportation modes, captured line sections and dependency references as a movement order. A geometric source edit flags a linked plan for review, and the administrator chooses whether to rebase, retrace or keep the previous draft geometry. Keep authoring state in the editor and write committed changes to order rows and the administrative journal together. Preserve original event identity and scenario attribution when copying a scenario.

## Analytical terrain and execution (v0.5.0)

These defaults were chosen without explicit project-owner guidance. Each is reversible.

- **Separate analytical data path.** Movement reads dataset providers, never the visual style or tiles. Rationale: visual providers change without notice and do not expose stable values.
- **PAAT tiles over GeoTIFF in the browser.** A small documented format with typed bands, scale, offset and nodata, and composition fractions. It decodes without a GIS library. GeoTIFF/COG remains the preprocessing input. Revisit when a team tiling pipeline exists.
- **Corrections as scenario features.** Correction polygons reuse the existing feature model, GeoJSON exchange, undo and journal instead of a separate store. Fields sit under one property key so user properties survive.
- **Precedence order.** Datasets in catalog order, then historical corrections, then campaign changes. Ties break by effective date, then priority, then id, and equal-precedence disagreements are reported rather than hidden.
- **Coarse evidence never blocks.** Land/water from sources coarser than 2 km produces warnings and unknowns, so a 1:50m coastline cannot stop a valid passage.
- **Unknown is not 1.0.** Missing modifiers, speeds or terrain produce Unknown. Execution through unknown intervals requires an approved provisional speed (Warning or Assumption policy) and is refused under Strict.
- **Slowest physical mover.** Ground and naval formations move at the slowest physical mover. Controllers are not extra movers unless marked as such.
- **Midpoint sampling.** Each route piece takes a midpoint sample with a 500 m default step and a 4,000-sample cap. It is simple, deterministic and fast enough (see the [v0.5.0 report](V0_5_0_REPORT.md)). No Web Worker was introduced because measurements did not show a need.
- **Cumulative-distance execution.** Position is derived from the cumulative route distance, not integrated step by step, so split advances match single advances.
- **Pilot region.** The Singapore and southern Johor pilot uses ESA WorldCover 2021 and Copernicus GLO-90 at 0.002°. It is a small, well-documented coastline inside the theatre with reclamation that exercises corrections.

## Player participation (v0.9.0)

These defaults were chosen without explicit project-owner guidance. Each is reversible.

- **Participation records live on the server, not in the portable format.** Members, grants, visibility rules, intelligence, submissions, adjudications and notifications are `play.*` rows in the campaign tables. Rationale: they belong to one shared campaign and contain account IDs. The scenario schema version is unchanged, so no portable-format migration was needed.
- **Views are rebuilt per member and diffed.** Non-administrators never receive the unrestricted change log. The server keeps a hash of each row of the last view it sent and sends only the rows that differ. Rationale: it is the simplest construction that cannot leak a hidden row through replay. Row hashes are cached by object identity, so 36 observers on the 832-record Japan campaign stay within half a second of an edit.
- **Any change of access resets the client.** A changed role, faction, grant, rule or setting forces a fresh snapshot instead of an incremental diff. Rationale: a diff across a permission change could imply what was removed.
- **The campaign revision number is visible to players.** Hidden changes send no event, and the view's timestamps and revision markers are normalized, but a player who reconnects can notice that the counter advanced. Hiding it would need a separate per-viewer counter.
- **Orders are proposals.** The authoritative movement order or air mission is created only at approval, and it starts from the formation's position at that moment. Players use the existing planner with any of the subject's movement modes. Infrastructure legs are traced at approval.
- **Player exports are not importable.** They are records of what the player could see (`pacific-atlas-player-view`), not scenarios.
- **Hidden and missing records return the same 404.** Rationale: different errors would confirm that a hidden record exists.
- **Deny grants remove the rights they name.** At equal distance a deny beats an allow. Rationale: an exception must always be able to override an inherited grant.
- **Batches of dependent orders are refused.** Two orders in a batch that share a formation must be reviewed separately. Rationale: it keeps the preview equal to the commit.
- **Reversal skips participation records.** Undoing an approval restores the scenario records but leaves the order's audit trail. An administrator records the outcome on the order.
- **Membership events use the existing journal kinds.** Rationale: the portable `EventKind` enum stays unchanged.

## Reference catalog and research import (v0.9.1)

These defaults were chosen without explicit project-owner guidance. Each is reversible.

- **Catalogs are stored in the browser, not in PostgreSQL.** They live in a separate IndexedDB database (`pacific-atlas-catalogs`) and are exported and imported as `pacific-atlas-catalog` JSON. Shared campaigns receive only the selected entries through `catalog.apply`. Rationale: the catalog is reference data reused across campaigns; a server table can be added when several administrators need to edit one catalog.
- **The portable scenario format is unchanged.** Template links live in `additional.catalog`. No migration was needed.
- **Matching uses the catalog ID only.** Name, alias or inventory overlaps are reported as ambiguous and block commit until decided.
- **Upgrade is the default strategy.** Unknown is filled and an Estimate is replaced by a Reported value; anything else is a conflict decided per value.
- **Applying never touches campaign state.** Only templates change. Differing non-provisional scenario values are kept unless the administrator chooses to replace them.
- **Mobility categories and resources are reference-only.** They have inventories and research briefs but are not yet applied to scenario profiles or resource definitions.
- **`authorizedEquipment` is recorded but not applied** to ground templates, because equipment allocation is campaign state.
- **The joint acceptance test applies the provisional Japan gameplay package to every faction** of a disposable copy, and adds three labeled test regions and one labeled naval test fixture, because the joint scenario has no Allied gameplay values or regional clocks yet.

## Aircraft characteristics revision

These defaults were chosen without explicit project-owner guidance. Each is reversible.

- **No scenario schema version change.** The retired fields migrate on read into `archivedCharacteristics`, so nothing is lost and older files open unchanged. Rationale: the change is additive except for two fields that are preserved as evidence.
- **External-fuel endurance is unknown.** The internal endurance figure is not used with external tanks; fuel capacity and the consumption profile still limit the flight. Rationale: using the internal figure would under-state the flight and inventing a figure would be a derivation.
- **One external configuration per template.** Catalog application writes the configuration of the selected external fuel capacity and skips external values selected from a different configuration, with a note in the preview. Every configuration stays in the catalog as an observation. Rationale: a mission must never mix figures from different tank fits.
- **Different external configurations are not a source disagreement.** The import preview reports how many configurations were observed instead.
- **The research inventory fingerprint is unchanged** (`2tw8-hnytc`), because it fingerprints the scenario records, not the dictionary. The requested characteristic list in the aircraft inventory changed.
- **Retired characteristics are still accepted on import** with a warning, as archival evidence, but are excluded from the JSON Schema for new research and are never applied.
- **Provisional retired values in the shipped playable scenario were removed**, not archived, because they were package assumptions, not historical evidence.

## Naval characteristics revision

These defaults were chosen without explicit project-owner guidance. Each is reversible.

- **A characteristic dictionary revision number** (`dictionaryRevision`, now 4) identifies the characteristic set. The research format stays `pacific-atlas-research` version 1 because older datasets still import: retired characteristics are accepted with a warning and kept as evidence with their sources. Datasets may declare the revision they were prepared against; an older revision warns and a newer one is refused.
- **No new simulation behavior.** The seven new ship characteristics are stored, researched, applied and shown, but no movement, aviation or logistics rule reads them yet. Seaplane capacity does not make a ship an aviation host.
- **The commissioning date override uses the existing ship `overrides`**, the same mechanism as other class characteristics.
- **Cargo volume uses `m3` as the canonical unit symbol** (cubic feet accepted).
- **Research inventory fingerprint unchanged** (`2tw8-hnytc`); only the requested characteristics of the ship-class inventory changed.

## Naval logistics rules (2026-12-06)

- **Seaplane eligibility uses a new aircraft-type flag `seaplane`** (dictionary revision 4). Seaplane capacity makes a ship an aviation host for seaplanes only; it does not make it a carrier.
- **Air units on a non-aviation ship or formation are carried as cargo**, not operated, and are not checked against cargo tonnage or volume.
- **Embarked troops are checked against summed ship `troopCapacity`** under the existing capacity policy. Unknown values warn as unverified.
- **Convoy speed is a gameplay value set by the administrator.** Nothing is assumed when it is empty.
- **Fuel transfer distance is reported, not limited**, and no transfer rate, loading time or replenishment speed is assumed.
- **An emptied convoy is removed** unless ships were attached to it.

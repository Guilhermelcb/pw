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

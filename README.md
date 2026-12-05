# Pacific Atlas · pw4

A local geographical and military scenario editor for the Pacific War campaign. The first visit opens a fictional Western Pacific geography sandbox centered at 130° E, 17° N on December 8, 1941. The web editor offers historical campaign and modern reference styles from OpenFreeMap, with bundled Natural Earth geography as a fallback. Hillshade is optional and uses Mapterhorn elevation tiles.

## Open the local build

Open `dist/Pacific-Atlas.html` in a desktop browser with WebGL 2 and IndexedDB. The standalone copy includes the map, code, styles, and licenses. Browser handling of local-file storage varies. For a stable storage origin, serve the included build on localhost from the project directory:

```sh
python3 -m http.server 4173 --bind 127.0.0.1 --directory dist
```

Open **http://127.0.0.1:4173/Pacific-Atlas.html** for the bundled standalone editor. Use the same browser profile and origin to reopen local scenarios. Use **Export → Complete scenario** to move them between browsers or computers. External historical tile layers need access to the registered tile service.

## Try the editor

1. Select **Survey stations**, then the **Point** tool and click on the map. The inspector opens for the new point. Use **Edit details** to give it a name.
2. Choose **Sea lanes** and use **Line**. Click two or more vertices, then choose **Finish** or press Enter. Esc cancels the sketch. Polygon drawing needs three distinct vertices.
3. Choose **Edit vertices** in the inspector. Drag a handle to move it, click a midpoint to insert a vertex, or right-click a handle to remove it. Undo and redo apply to completed edits.
4. Use **Import** to preview a WGS 84 GeoJSON file. Choose a destination layer or create one with a category, inspect the preview, then import. Choose **Pacific Atlas GeoJSON** when exchanging several layers and their categories.
5. The scenario name in the header opens local files. Create, duplicate, rename, delete, or start a fresh sandbox there. Use **Use current map view on reopen** to save a preferred opening camera. The fresh sandbox, which is also the first scenario on a new browser, includes a fictional demonstration order of battle: the Meridian Commonwealth (demo) with a division of regiments and template-based battalions on Luzon, a fleet of three task forces whose carriers host squadrons, and four installations. All of it is labeled as demonstration data, not historical records.
6. Choose **Military sandbox** in the scenario menu for a fictional order of battle, or open **Military** in any scenario to author factions, commands, units, installations and templates. Search for a record and use **Locate** to inspect its position on the map.
7. Choose **Formation sandbox** to explore deep hierarchies and nested physical positions. In **Military**, change the hierarchy perspective, select **Seaward Group**, and open **Physical formation** to inspect its ships, change the heading, or preview a layout. Use **Event journal** to review the resulting administrative actions.

8. Choose **Movement sandbox** to plot or reopen a fictional route. Select **Movement orders** to compare drafts and review the seeded road, railway and Date Line routes. [Movement order guide](docs/MOVEMENT_ORDERS.md)
9. Choose **Terrain & Movement sandbox** for fictional analytical terrain, historical corrections and demonstration mobility profiles. Open **Analytical terrain** in the sidebar to choose an analytical layer or **Inspect terrain at a map point**. Then open the **Kestrel road march** order, choose **Assess route**, **Start execution**, **Preview advance** and **Confirm advance** to move the division. [Movement execution](docs/MOVEMENT_EXECUTION.md)
10. On the development server or an HTTP-served build, **Analytical terrain → Register Singapore and Johor pilot dataset** adds real modern land cover and elevation for that region. [Terrain datasets](docs/TERRAIN_DATASETS.md)

11. **Analytical terrain → Register Luzon pilot datasets** adds modern regional vectors, land cover, elevation and observed surface water. Use **Dataset coverage** to locate registered footprints. [Regional data pipeline](docs/TERRAIN_DATASETS.md)
12. Choose **Campaign clocks sandbox** and open the date and time button in the header. Three fictional regions and four scheduled departures are ready, with fictional fuel and supply inventories. Choose regions and a duration, **Preview advancement**, inspect each formation with **Show on map**, then **Confirm advancement**. The preview lists fuel and supply consumption; Tern Task Force stops when Skua reaches its fuel reserve. [Regional campaign clocks](docs/CAMPAIGN_CLOCKS.md) · [Resources](docs/RESOURCES.md)

## Develop

Use Node.js 24 and pnpm 11.25.0. Local validation used Node 24.22.3. Run these commands in the project root:

```sh
pnpm install --frozen-lockfile
pnpm dev
pnpm typecheck
pnpm lint
pnpm test
pnpm exec playwright install chromium
PW_DISABLE_TS_ESM=1 pnpm test:e2e
pnpm build
```

Vite prints the local development URL. The build writes static files to `dist/`. Run the standalone build after the production build to keep both outputs. Set `PW_DISABLE_TS_ESM=1` for the pinned Playwright version on Node 24 so Node can load the TypeScript tests directly.

```sh
pnpm build:offline
pnpm test:offline
```

The offline builder can also use an installed TypeScript compiler via the `TYPESCRIPT_MODULE` environment variable. The web application and standalone build share the same TSX, schemas and repository. `dist/` is local build output and is ignored by Git.

## Project guide

See the [military editor guide](docs/MILITARY_DOMAIN.md), [map workflow](docs/MAP_SYSTEM.md), [architecture](docs/ARCHITECTURE.md), [data format](docs/DATA_MODEL.md), [terrain datasets](docs/TERRAIN_DATASETS.md), [terrain analytics](docs/TERRAIN_ANALYTICS.md), [historical corrections](docs/HISTORICAL_TERRAIN_CORRECTIONS.md), [ground mobility](docs/GROUND_MOBILITY.md), [movement execution](docs/MOVEMENT_EXECUTION.md), [infrastructure crossings](docs/INFRASTRUCTURE_CROSSINGS.md) [regional campaign clocks](docs/CAMPAIGN_CLOCKS.md), [resources and consumption](docs/RESOURCES.md), the [v0.6.2 report](docs/V0_6_2_REPORT.md) and the [v0.6.3 report](docs/V0_6_3_REPORT.md). Third-party notices are in `licenses/`.


The [air operations guide](docs/AIR_OPERATIONS.md) covers mission planning, availability, range overlays and the campaign fuel workflow. See the [v0.7.0 integration report](docs/V0_7_0_REPORT.md) for validation and limitations.

v0.8.0 adds optional shared campaigns backed by a server: see [shared campaigns](docs/MULTIPLAYER.md), [deployment](docs/DEPLOYMENT.md) and the [v0.8.0 report](docs/V0_8_0_REPORT.md), which also covers acceptance of the Japan 1941 scenario.

v0.8.1 adds a [playable Japan 1941 test scenario](scenarios/japan-oob/PLAYABLE.md) with provisional gameplay values, bulk administrative editing, shared-mode administration with server-side reversal, and a Render deployment configuration. See the [v0.8.1 report](docs/V0_8_1_REPORT.md).

# Pacific Atlas · pw4

A local geographical scenario editor for the Pacific War campaign. The first visit opens a fictional Western Pacific sandbox centered at 130° E, 17° N. The date is December 8, 1941. Coastlines and lakes come from Natural Earth. The editable scenario features are fictional.

## Open the local build

Open `dist/Pacific-Atlas.html` in a desktop browser with WebGL 2 and IndexedDB. The standalone copy includes the map, code, styles, and licenses. Browser handling of local-file storage varies. For a stable storage origin, serve the included build on localhost from the project directory:

```sh
python3 -m http.server 4173 --bind 127.0.0.1 --directory dist
```

Open **http://127.0.0.1:4173**. Use the same browser profile and origin to reopen local scenarios. Use **Export → Complete scenario** to move them between browsers or computers. External historical tile layers need access to the registered tile service.

## Try the editor

1. Select **Survey stations**, then the **Point** tool and click on the map. The inspector opens for the new point. Use **Edit details** to give it a name.
2. Choose **Sea lanes** and use **Line**. Click two or more vertices, then choose **Finish** or press Enter. Esc cancels the sketch. Polygon drawing needs three distinct vertices.
3. Choose **Edit vertices** in the inspector. Drag a handle to move it, click a midpoint to insert a vertex, or right-click a handle to remove it. Undo and redo apply to completed edits.
4. Use **Import** to preview a QGIS GeoJSON file. Choose a destination layer, inspect any rejected records, then import. Use **Export** for a single feature, a layer, all editable features, or a whole scenario.
5. The scenario name in the header opens local files. Create, duplicate, rename, delete, or start a fresh sandbox there. Use **Use current map view on reopen** to save a preferred opening camera.

## Develop

Install Node.js 22 and pnpm 10.12.1. Run these commands in the project root:

```sh
pnpm install
pnpm dev
pnpm typecheck
pnpm lint
pnpm test
pnpm exec playwright install chromium
pnpm test:e2e
pnpm build
```

Vite prints the local development URL. The build writes static files to `dist/`. To regenerate the network-independent preview and run domain checks against its embedded code, run:

```sh
pnpm build:offline
pnpm test:offline
```

The offline builder can also use an installed TypeScript compiler via the `TYPESCRIPT_MODULE` environment variable. The web application and standalone build share the same TSX, schemas and repository. `dist/` is local build output and is ignored by Git.

## Project guide

Read [the map workflow](docs/MAP_SYSTEM.md) for QGIS imports and historical overlays. [Architecture](docs/ARCHITECTURE.md), [data format](docs/DATA_MODEL.md), [requirements](docs/REQUIREMENTS.md), [decisions](docs/DECISIONS.md), [campaign rules](docs/GAME_RULES.md), [permissions](docs/PERMISSIONS.md) and [roadmap](docs/ROADMAP.md) describe the implementation and later work. Third-party notices are in `licenses/`.

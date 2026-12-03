# Local editor scope

Implemented in source: continuous world map, Philippine Sea opening camera, collapsible panels, custom layers, ordering, visibility, opacity, zoom limits, feature inspection, point/line/polygon drawing, multipart editing, XYZ references, temporary distance/area tools, local scenario management, GeoJSON interchange, undo/redo and complete scenario JSON.

The initial sandbox uses fictional stations, lanes, roads, a railway, territories, a resource area and two survey regions. Future campaign entities will require their own models.

The installed-dependency TypeScript/Vite pipeline, lint, unit tests, Chromium integration tests and standalone-build checks passed on December 2, 2026. Vector integration coverage includes import warnings, property and multipart preservation, geometry edits, undo/redo, persistence across a full browser restart, and scenario export/import. See [validation results](VALIDATION.md) for scope and runtime details. Acceptance testing with a real QGIS vector export remains open.

v0.1.1 adds OpenFreeMap reference styles, Natural Earth fallback, Mapterhorn hillshade, historical overlay metadata and raster overzoom, grouped geography, broader property fields, GIS interchange improvements and save recovery. See the [v0.1.1 report](V0_1_1_REPORT.md) for verified coverage and remaining work.

# v0.1.0 scope

Implemented in source: continuous world map, Philippine Sea opening camera, collapsible panels, custom layers, ordering, visibility, opacity, zoom limits, feature inspection, point/line/polygon drawing, multipart editing, XYZ references, temporary distance/area tools, local scenario management, GeoJSON interchange, undo/redo and complete scenario JSON.

The initial sandbox uses fictional stations, lanes, roads, a railway, territories, a resource area and two survey regions. Future campaign entities will require their own models.

The installed-dependency TypeScript/Vite pipeline, lint, unit tests, Chromium integration tests and standalone-build checks passed on December 2, 2026. Vector integration coverage includes import warnings, property and multipart preservation, geometry edits, undo/redo, persistence across a full browser restart, and scenario export/import. See [validation results](VALIDATION.md) for scope and runtime details. Acceptance testing with a real QGIS vector export remains open.

Current property editing is schema-neutral JSON. Category-specific property controls, full topology checks, editable basemap labels and direct local image registration remain open.

# Version 1 scenario JSON

A complete export carries schemaVersion, id, name, description, UTC campaignDate, createdAt, updatedAt, opening camera, ordered layers and features. Layer index zero renders on top. Layers record category, color, visibility, opacity, editable state, zoom range and source. A historical raster layer also records its XYZ URL, bounds, date, attribution and description. Geographic game regions are ordinary polygon records in the Regions category.

Every feature has a unique ID, owning layer ID, display name, geometry, properties, timestamps and optional color. The property object can carry original QGIS classifications, notes and source fields. FeatureCollection exports set the GeoJSON name property to the current display name. Complete scenario exports preserve the original properties, styles and ordering.

Coordinates use longitude followed by latitude in decimal degrees. The editor validates supported geometry structure, coordinate ranges, distinct vertices and ring closure. It does not perform complete topology validation. Current import accepts schema version 1. A complete scenario import gets a new local document ID and retains feature relationships.

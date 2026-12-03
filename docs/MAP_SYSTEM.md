# Map and GIS workflow

Natural Earth 1:50m land and 1:110m lakes provide bundled global reference geography. Generalization is visible at high zoom. Names on the map identify selected western Pacific geographical features. Coordinates and scale update with navigation. Theater view restores the Philippine Sea camera. Fit layer and Fit feature use the shortest longitudinal extent across the Date Line.

In QGIS select **Export → Save Features As**, choose **GeoJSON** and **EPSG:4326 – WGS 84**. Keep fields you want to edit. Import a Feature or FeatureCollection in the editor. Supported geometries are Point, LineString, Polygon, MultiLineString and MultiPolygon. Repeated IDs receive fresh IDs. The preview reports the supported count and rejected rows. Confirming imports the valid features. The layer color, opacity and position control its rendering.

For scanned maps, add control points in QGIS Georeferencer, choose a transformation appropriate to the scan and rectify to a GeoTIFF. Generate web tiles with GDAL in XYZ orientation. For example, run `gdal2tiles.py --xyz -z 0-9 rectified.tif tiles/`. Serve the tiles from a CORS-enabled origin. Add a Historical raster layer and enter its URL template, bounds, zoom range, date and attribution. The scenario stores references to the tiles. A raw scan needs external georeferencing before this workflow.

Distance uses Turf geodesic length in kilometers and nautical miles. Polygon area uses Turf spherical area in square kilometers. Longitude unwrapping is a rendering and measurement operation. Original WGS 84 coordinates are retained in the scenario.

import assert from 'node:assert/strict';
export function cases({ model, gis, history, sample }) {
  const samplePoint = { type: 'Point', coordinates: [130, 17] };
  const line = {
    type: 'LineString',
    coordinates: [
      [179, 0],
      [-179, 0],
    ],
  };
  const collection = (...features) => ({ type: 'FeatureCollection', features });
  const geo = (id, geometry = samplePoint) => ({
    type: 'Feature',
    id,
    geometry,
    properties: { name: 'Test', classification: 'local' },
  });
  return {
    'Fictional scenario survives a JSON round trip'() {
      const s = sample.sandbox();
      assert.deepEqual(
        JSON.parse(JSON.stringify(model.parseScenario(JSON.parse(JSON.stringify(s))))),
        JSON.parse(JSON.stringify(s))
      );
    },
    'Scenario rejects unsupported versions'() {
      assert.throws(
        () => model.parseScenario({ ...sample.sandbox(), schemaVersion: 2 }),
        /version/
      );
    },
    'Scenario rejects duplicate features and missing layers'() {
      let s = sample.sandbox();
      s.features.push(s.features[0]);
      assert.throws(() => model.parseScenario(s));
      s = sample.sandbox();
      s.features[0].layerId = 'missing';
      assert.throws(() => model.parseScenario(s));
    },
    'Layer visibility, opacity and order round-trip'() {
      const s = sample.sandbox();
      s.layers.reverse();
      s.layers[0].opacity = 0.3;
      s.layers[0].visible = false;
      const out = model.parseScenario(s);
      assert.equal(out.layers[0].id, s.layers[0].id);
      assert.equal(out.layers[0].opacity, 0.3);
      assert.equal(out.layers[0].visible, false);
    },
    'Import preserves properties and assigns collision-free IDs'() {
      const r = gis.readGeoJSON(collection(geo('a'), geo('a'), geo(2)), 'layer', ['2']);
      assert.equal(r.features.length, 3);
      assert.equal(new Set(r.features.map((f) => f.id)).size, 3);
      assert.equal(r.features[0].id, 'a');
      assert.equal(r.features[0].properties.classification, 'local');
      assert.notEqual(r.features[2].id, '2');
    },
    'Export produces editable QGIS features'() {
      const r = gis.readGeoJSON(geo('pt'), 'layer');
      const back = gis.readGeoJSON(gis.toGeoJSON(r.features), 'new');
      assert.equal(back.features[0].id, 'pt');
      assert.equal(back.features[0].layerId, 'new');
      assert.equal(back.features[0].geometry.coordinates[0], 130);
    },
    'Bad records reported individually'() {
      const r = gis.readGeoJSON(
        collection(
          geo('valid'),
          geo('bad', { type: 'Point', coordinates: [240, 10] }),
          geo('bad2', { type: 'GeometryCollection', geometries: [] })
        ),
        'x'
      );
      assert.equal(r.features.length, 1);
      assert.equal(r.errors.length, 2);
    },
    'Empty rings rejected safely'() {
      assert.equal(model.geometry.safeParse({ type: 'Polygon', coordinates: [[]] }).success, false);
    },
    'Projected data rejected'() {
      assert.throws(
        () => gis.readGeoJSON({ ...collection(), crs: { properties: { name: 'EPSG:3857' } } }, 'x'),
        /4326/
      );
    },
    'MultiPolygon holes survive import and export'() {
      const g = {
        type: 'MultiPolygon',
        coordinates: [
          [
            [
              [0, 0],
              [2, 0],
              [2, 2],
              [0, 0],
            ],
            [
              [0.5, 0.4],
              [0.7, 0.4],
              [0.7, 0.5],
              [0.5, 0.4],
            ],
          ],
        ],
      };
      const r = gis.readGeoJSON(geo('multi', g), 'x');
      assert.equal(
        JSON.stringify(gis.toGeoJSON(r.features).features[0].geometry),
        JSON.stringify(g)
      );
    },
    'Date Line route measures about 222.4 km'() {
      const m = gis.metric(line);
      assert.ok(m.value > 222 && m.value < 223);
      assert.equal(m.unit, 'km');
    },
    'Date Line fit uses a two-degree extent'() {
      const [w, , e] = gis.extent([{ geometry: line }]);
      assert.equal(e - w, 2);
      assert.equal(gis.displayGeometry(line).coordinates[1][0], 181);
    },
    'Area calculation handles Date Line crossing'() {
      const g = {
        type: 'Polygon',
        coordinates: [
          [
            [179, 0],
            [-179, 0],
            [-179, 1],
            [179, 1],
            [179, 0],
          ],
        ],
      };
      const m = gis.metric(g);
      assert.ok(m.value > 24000 && m.value < 25500);
    },
    'Undo and redo restore creation and deletion'() {
      const h = new history.History(2);
      const s = model.newScenario('Trial'),
        f = model.newFeature(s.layers[0].id, 'Marker', samplePoint);
      h.record(s);
      const next = { ...s, features: [f] };
      h.record(next);
      const deleted = { ...next, features: [] };
      assert.equal(h.undo(deleted).features[0].id, f.id);
      assert.equal(h.undo(next).features.length, 0);
      assert.equal(h.redo(s).features.length, 1);
      h.record(next);
      assert.equal(h.canRedo, false);
    },
  };
}

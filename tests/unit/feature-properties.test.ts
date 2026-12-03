import { expect, test } from 'vitest';
import { editFeatureProperties, featurePropertyEditor } from '../../packages/domain/feature-properties.js';

test('Structured edits preserve imported values and store typed replacements', () => {
  const original = { routeType: 'Survey', seasonal: 'unknown', provenance: { sheet: 'A-01' } };
  const editor = featurePropertyEditor('Sea lanes', original);
  const additional = JSON.stringify(editor.additional, null, 2);
  const unchanged = (key: string) => editor.fields.find((field) => field.key === key)?.input ?? '';
  expect(editFeatureProperties('Sea lanes', original, additional, unchanged)).toEqual(original);
  expect(editFeatureProperties('Sea lanes', original, additional, (key) =>
    key === 'seasonal' ? 'false' : ''
  )).toEqual({ seasonal: false, provenance: original.provenance });
});

test('Road lane edits require a positive safe integer', () => {
  for (const input of ['0', '1.5', '9007199254740992', 'Infinity']) {
    expect(() => editFeatureProperties('Roads', {}, '{}', (key) =>
      key === 'lanes' ? input : ''
    )).toThrow('Enter a positive whole number of lanes.');
  }
});

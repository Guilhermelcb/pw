import type { DatasetManifest } from '../domain/terrain/schema.js';

/** Coarse global land and lakes from the bundled Natural Earth data (public domain). Used only as a last fallback. */
export const naturalEarthManifest: DatasetManifest = {
  id: 'natural-earth-coarse-surface', name: 'Natural Earth land and lakes (coarse)', revision: '1:50m land, 1:110m lakes',
  kind: 'vector', provides: ['surface', 'landFraction'], evidence: 'Coarse reference', bounds: [-180, -90, 180, 90],
  resolutionMeters: 5000,
  sources: [{ name: 'Natural Earth', license: 'Public domain', attribution: 'Made with Natural Earth', url: 'https://www.naturalearthdata.com/' }],
  limitations: ['Coarse generalized coastlines: suitable for strategic warnings, not for blocking movement near coasts.',
    'Modern geography, not historically corrected.'],
};

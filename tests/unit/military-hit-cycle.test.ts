import { expect, test } from 'vitest';
import { nextMilitaryHit } from '../../apps/web/src/military/hit-cycle.js';

test('Repeated clicks cycle through unique overlapping units in stable order', () => {
  const hits = ['c', 'a', 'b', 'a'];
  expect(nextMilitaryHit(hits, '')).toBe('a');
  expect(nextMilitaryHit(hits, 'a')).toBe('b');
  expect(nextMilitaryHit(hits, 'b')).toBe('c');
  expect(nextMilitaryHit(hits, 'c')).toBe('a');
  expect(nextMilitaryHit([], 'a')).toBeUndefined();
});

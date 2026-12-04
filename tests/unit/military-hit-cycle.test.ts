import { expect, test } from 'vitest';
import { counterPositionKey, nextMilitaryHit } from '../../apps/web/src/military/hit-cycle.js';

test('Repeated clicks cycle through unique overlapping units in stable order', () => {
  const hits = ['c', 'a', 'b', 'a'];
  expect(nextMilitaryHit(hits, '')).toBe('a');
  expect(nextMilitaryHit(hits, 'a')).toBe('b');
  expect(nextMilitaryHit(hits, 'b')).toBe('c');
  expect(nextMilitaryHit(hits, 'c')).toBe('a');
  expect(nextMilitaryHit([], 'a')).toBeUndefined();
});


test('Stack keys join both antimeridian spellings and preserve nearby distinct positions', () => {
  expect(counterPositionKey([-180, 12])).toBe(counterPositionKey([180, 12]));
  expect(counterPositionKey([179.999999, 12])).not.toBe(counterPositionKey([180, 12]));
  expect(counterPositionKey([179.999999, 12.000001])).not.toBe(counterPositionKey([179.999999, 12]));
});

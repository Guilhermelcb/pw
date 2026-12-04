import { expect, test } from 'vitest';
import { spreadMarkers, type ScreenMarker } from '../../apps/web/src/military/declutter.js';

function separated(markers: Iterable<ScreenMarker>, width: number, height: number) {
  const points = [...markers];
  for (let i = 0; i < points.length; i++) for (let j = 0; j < i; j++) {
    expect(Math.abs(points[i].x - points[j].x) >= width - 1e-6 || Math.abs(points[i].y - points[j].y) >= height - 1e-6).toBe(true);
  }
}
test('Crowded fictional subformations surround their parent without overlapping icons or labels', () => {
  const markers = [{ id: 'z-parent', x: 500, y: 300 }, ...Array.from({ length: 80 }, (_, i) => ({
    id: 'child-' + i, parentId: 'z-parent', x: 500, y: 300,
  }))];
  const before = structuredClone(markers), placed = spreadMarkers(markers, 124, 72);
  expect(placed.get('z-parent')).toMatchObject({ x: 500, y: 300 });
  expect(placed.size).toBe(markers.length);
  separated(placed.values(), 124, 72);
  expect([...placed.values()].some((point) => point.x < 500)).toBe(true);
  expect([...placed.values()].some((point) => point.x > 500)).toBe(true);
  expect(markers).toEqual(before);
  expect(spreadMarkers([...markers].reverse(), 124, 72)).toEqual(placed);
});
test('Nearby distinct anchors are resolved too, while separated records stay at their actual points', () => {
  const markers = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 20, y: 20 }, { id: 'c', x: 500, y: 500 }];
  const placed = spreadMarkers(markers);
  separated(placed.values(), 52, 48);
  expect(placed.get('c')).toEqual(markers[2]);
});
test('A moved or edited formation carries the same display array without mutating its geographic records', () => {
  const markers = [{ id: 'parent', x: 0, y: 0 }, { id: 'child', parentId: 'parent', x: 0, y: 0 }];
  const first = spreadMarkers(markers), moved = spreadMarkers(markers.map((point) => ({ ...point, x: point.x + 310, y: point.y - 75 })));
  for (const point of first.values()) expect(moved.get(point.id)).toMatchObject({ x: point.x + 310, y: point.y - 75 });
});
test('Negative projected Date Line positions, invalid projections and cyclic references terminate safely', () => {
  const placed = spreadMarkers([{ id: 'a', parentId: 'b', x: -100, y: -200 },
    { id: 'b', parentId: 'a', x: -100, y: -200 }, { id: 'invalid', x: Infinity, y: 0 }]);
  expect(placed.size).toBe(2);
  separated(placed.values(), 52, 48);
  expect(() => spreadMarkers([], 0)).toThrow();
});
test('A crowded theater keeps displayed markers close to their anchors', () => {
  const markers = Array.from({ length: 700 }, (_, i) => ({ id: 'unit-' + i, x: 500 + (i % 5), y: 300 + (i % 7) }));
  const placed = spreadMarkers(markers, 124, 72, 1);
  expect(placed.size).toBeGreaterThan(0);
  expect(placed.size).toBeLessThan(markers.length);
  for (const [id, point] of placed) {
    const anchor = markers.find((marker) => marker.id === id)!;
    expect(Math.hypot(point.x - anchor.x, point.y - anchor.y)).toBeLessThanOrEqual(124.001);
  }
  separated(placed.values(), 124, 72);
});

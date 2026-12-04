import type { Location } from '../../../../packages/domain/military/positions.js';

/** Both antimeridian spellings identify one point. Keep all other coordinates at their stored precision. */
export const counterPositionKey = ([longitude, latitude]: Location) => JSON.stringify([longitude === 180 ? -180 : longitude, latitude]);

/** Cycle through all military records beneath the pointer in a stable order. */
export function nextMilitaryHit(ids: string[], selected: string) {
  const candidates = [...new Set(ids)].sort();
  return candidates.length ? candidates[(candidates.indexOf(selected) + 1) % candidates.length] : undefined;
}

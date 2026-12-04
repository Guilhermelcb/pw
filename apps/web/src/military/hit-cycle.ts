/** Cycle through all military records beneath the pointer in a stable order. */
export function nextMilitaryHit(ids: string[], selected: string) {
  const candidates = [...new Set(ids)].sort();
  return candidates.length ? candidates[(candidates.indexOf(selected) + 1) % candidates.length] : undefined;
}

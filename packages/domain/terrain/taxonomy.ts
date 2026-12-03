/**
 * Analytical terrain taxonomy. Categories describe land-cover composition only. Elevation, slope, wetness,
 * land/water surface and infrastructure are separate characteristics, so one location can be forested, steep,
 * seasonally wet and crossed by a road at the same time. The list is an initial, configurable vocabulary and not a
 * definitive historical ontology.
 */
export const terrainClasses = [
  { id: 'open-ground', label: 'Open ground' },
  { id: 'grassland', label: 'Grassland' },
  { id: 'scrub', label: 'Scrub' },
  { id: 'agricultural', label: 'Agricultural land' },
  { id: 'plantation', label: 'Plantation' },
  { id: 'forest', label: 'Forest' },
  { id: 'dense-forest', label: 'Dense forest or jungle' },
  { id: 'wetland', label: 'Wetland' },
  { id: 'swamp', label: 'Swamp' },
  { id: 'mangrove', label: 'Mangrove' },
  { id: 'urban', label: 'Urban or built-up area' },
  { id: 'bare', label: 'Bare ground' },
  { id: 'sand', label: 'Sand' },
  { id: 'rocky', label: 'Rocky terrain' },
  { id: 'snow-ice', label: 'Snow or ice' },
  { id: 'inland-water', label: 'Inland water' },
  { id: 'coastal-water', label: 'Coastal water' },
  { id: 'open-sea', label: 'Open sea' },
  { id: 'unknown', label: 'Unknown' },
] as const;
export type TerrainClass = typeof terrainClasses[number]['id'];
export const terrainClassIds = terrainClasses.map((item) => item.id) as TerrainClass[];
export const terrainLabel = (id: string) => terrainClasses.find((item) => item.id === id)?.label ?? id;
export const waterClasses = new Set<string>(['inland-water', 'coastal-water', 'open-sea']);

/**
 * ESA WorldCover 2021 v200 class translation. WorldCover identifies tree cover but not jungle density, and water
 * class 80 includes both sea and inland water. Those distinctions come from other evidence or corrections.
 */
export const worldCoverClasses: Record<number, { name: string; terrain: TerrainClass; note?: string }> = {
  10: { name: 'Tree cover', terrain: 'forest', note: 'Does not distinguish jungle, plantation or forest density.' },
  20: { name: 'Shrubland', terrain: 'scrub' },
  30: { name: 'Grassland', terrain: 'grassland' },
  40: { name: 'Cropland', terrain: 'agricultural', note: 'Modern cropland; historical extent may differ.' },
  50: { name: 'Built-up', terrain: 'urban', note: 'Modern settlement extent.' },
  60: { name: 'Bare / sparse vegetation', terrain: 'bare' },
  70: { name: 'Snow and ice', terrain: 'snow-ice' },
  80: { name: 'Permanent water bodies', terrain: 'inland-water', note: 'Includes sea; land/water evidence separates them.' },
  90: { name: 'Herbaceous wetland', terrain: 'wetland' },
  95: { name: 'Mangroves', terrain: 'mangrove' },
  100: { name: 'Moss and lichen', terrain: 'open-ground' },
};

/** Dominant class of a composition, or undefined for an empty composition. Ties resolve by taxonomy order. */
export function dominant(composition: Partial<Record<string, number>> | undefined) {
  let best: string | undefined, value = 0;
  for (const id of terrainClassIds) {
    const share = composition?.[id] ?? 0;
    if (share > value + 1e-9) { best = id; value = share; }
  }
  return best;
}

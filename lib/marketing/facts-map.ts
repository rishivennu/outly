/**
 * R1472: the dotted world map's grid, shared by the server (lib/marketing/facts-live.ts draws the dots) and the browser
 * (the visitor's own place), so both use the same projection. Pure and tiny on purpose: it ships to the browser.
 * One dot every MAP_STEP degrees, from 75N down to 57S (the land mask leaves Antarctica out).
 */
export const MAP_STEP = 3;
export const MAP_TOP = 75;
export const MAP_COLS = 360 / MAP_STEP;
export const MAP_ROWS = Math.round((MAP_TOP + 57) / MAP_STEP);

/** Where a place sits on the map, as percentages of the map box. Null when it is off the drawn band. */
export function mapPoint(lat: number, lng: number): { x: number; y: number } | null {
  const y = ((MAP_TOP - lat) / (MAP_ROWS * MAP_STEP)) * 100;
  if (y < 0 || y > 100 || lng < -180 || lng > 180) return null;
  return { x: ((lng + 180) / 360) * 100, y };
}

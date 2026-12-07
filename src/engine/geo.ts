/**
 * Normalizes Google Photos GPS coordinates to WGS84 decimal degrees `[lat, lng]`.
 *
 * Google Photos `lcxiM` and `fDcn4b` responses encode coordinates as E7 fixed-point
 * integers (`degrees * 1e7`, e.g. `[407127752, -740059728]` -> `[40.7127752, -74.0059728]`),
 * while local fixtures or normalized stores may already store decimal degrees.
 * Scaling is decided pairwise so near-equator / near-prime-meridian E7 values stay
 * in the exact same coordinate unit. Returns `null` for missing, non-finite, out-of-range,
 * or `(0, 0)` Null Island sentinel coordinates.
 */
export function normalizeGeoCoordinates(
  coords: readonly number[] | undefined
): [number, number] | null {
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const rawLat = coords[0];
  const rawLng = coords[1];
  if (typeof rawLat !== 'number' || typeof rawLng !== 'number') return null;
  if (!Number.isFinite(rawLat) || !Number.isFinite(rawLng)) return null;

  const isE7 =
    Number.isInteger(rawLat) &&
    Number.isInteger(rawLng) &&
    (Math.abs(rawLat) > 1_000 || Math.abs(rawLng) > 1_000);
  const lat = isE7 ? rawLat / 1e7 : rawLat;
  const lng = isE7 ? rawLng / 1e7 : rawLng;

  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  if (lat === 0 && lng === 0) return null;
  return [lat, lng];
}

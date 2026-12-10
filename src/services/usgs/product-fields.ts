/**
 * @fileoverview Field helpers shared by the USGS product projections — upstream
 * product properties and QuakeML values all arrive as strings.
 * @module services/usgs/product-fields
 */

/** Parse an upstream numeric string into a finite number; absent, blank, or unparseable yields undefined. */
export function num(value: unknown): number | undefined {
  if (typeof value !== 'string' || value.trim().length === 0) return;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Convert a finite epoch-ms product timestamp to ISO 8601 UTC. */
export function productUpdateTimeIso(updateTime: unknown): string | undefined {
  if (typeof updateTime !== 'number' || !Number.isFinite(updateTime)) return;
  const date = new Date(updateTime);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

/** Contribute `{ key: value }` when the value survived projection, nothing when it did not. */
export function maybe<K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}

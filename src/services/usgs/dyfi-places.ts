/**
 * @fileoverview Linear-time RFC 4180 CSV parser and projection for the USGS DYFI
 * `cdi_zip.txt` content file into the `dyfi_places` include group.
 * @module services/usgs/dyfi-places
 */

import { maybe, num } from './product-fields.js';
import type { DyfiPlace, DyfiPlaces } from './types.js';

/** The `dyfi` content file the `dyfi_places` include group reads. */
export const DYFI_PLACES_FILE = 'cdi_zip.txt';

/**
 * Single-pass RFC 4180 CSV parser over `cdi_zip.txt` text. Skips blank lines and
 * unquoted `#`-prefixed comment lines, handles `\r\n`, `\n`, and `\r` line endings,
 * and supports quoted fields containing commas, line breaks, and `""` escapes.
 * Throws on unclosed quotes or malformed quoting so the group degrades cleanly.
 */
function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  const len = text.length;
  let i = len > 0 && text.charCodeAt(0) === 0xfeff ? 1 : 0;

  while (i < len) {
    let probe = i;
    while (probe < len && (text[probe] === ' ' || text[probe] === '\t')) {
      probe++;
    }
    if (probe === len) break;
    const firstNonSpace = text[probe];
    if (firstNonSpace === '\n' || firstNonSpace === '\r') {
      i = firstNonSpace === '\r' && text[probe + 1] === '\n' ? probe + 2 : probe + 1;
      continue;
    }
    if (firstNonSpace === '#') {
      i = probe + 1;
      while (i < len && text[i] !== '\n' && text[i] !== '\r') i++;
      if (i < len) {
        i = text[i] === '\r' && text[i + 1] === '\n' ? i + 2 : i + 1;
      }
      continue;
    }

    const fields: string[] = [];
    while (true) {
      if (i < len && text[i] === '"') {
        i++;
        let spanStart = i;
        let parts: string[] | undefined;
        let closed = false;
        while (i < len) {
          if (text[i] === '"') {
            if (text[i + 1] === '"') {
              parts ??= [];
              parts.push(text.slice(spanStart, i + 1));
              i += 2;
              spanStart = i;
            } else {
              const tail = text.slice(spanStart, i);
              fields.push(parts === undefined ? tail : `${parts.join('')}${tail}`);
              i++;
              closed = true;
              break;
            }
          } else {
            i++;
          }
        }
        if (!closed) {
          throw new Error('Unclosed quoted field in DYFI cdi_zip.txt.');
        }
        if (i < len && text[i] !== ',' && text[i] !== '\r' && text[i] !== '\n') {
          throw new Error('Unexpected character after closing quote in DYFI cdi_zip.txt.');
        }
      } else {
        const start = i;
        while (i < len && text[i] !== ',' && text[i] !== '\r' && text[i] !== '\n') {
          if (text[i] === '"') {
            throw new Error('Unexpected quote inside unquoted field in DYFI cdi_zip.txt.');
          }
          i++;
        }
        fields.push(text.slice(start, i));
      }

      if (i < len && text[i] === ',') {
        i++;
        continue;
      }
      if (i < len) {
        i = text[i] === '\r' && text[i + 1] === '\n' ? i + 2 : i + 1;
      }
      break;
    }
    rows.push(fields);
  }
  return rows;
}

/**
 * Format the display place label for one `cdi_zip.txt` row:
 * - `::`-delimited international rows split on `::`, trim segments, drop empties, and join with `", "`.
 * - US/PR ZIP rows combine columns 8 (City), 9 (State), and 0 (ZIP) as `"<City>, <State> <ZIP>"`,
 *   preserving leading ZIP zeros and falling back cleanly when any part is blank.
 */
function formatDyfiPlace(zipOrLocation: string, city: string, state: string): string {
  if (zipOrLocation.includes('::')) {
    const segments = zipOrLocation
      .split('::')
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (segments.length > 0) return segments.join(', ');
  }
  const zip = zipOrLocation.trim();
  const trimmedCity = city.trim();
  const trimmedState = state.trim();
  if (trimmedCity.length > 0 && trimmedState.length === 0 && trimmedCity === zip) {
    return trimmedCity;
  }
  const regionZip = [trimmedState, zip].filter((part) => part.length > 0).join(' ');
  const formatted = [trimmedCity, regionZip].filter((part) => part.length > 0).join(', ');
  if (formatted.length === 0) {
    throw new Error('DYFI row has no place or ZIP label.');
  }
  return formatted;
}

function requiredNum(value: string | undefined, label: string): number {
  const parsed = num(value);
  if (parsed === undefined) throw new Error(`DYFI ${label} is not a finite number.`);
  return parsed;
}

function requiredNonNegInt(value: string | undefined, label: string): number {
  const parsed = requiredNum(value, label);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`DYFI ${label} is not a non-negative integer.`);
  }
  return parsed;
}

/**
 * Parse a USGS DYFI `cdi_zip.txt` file into per-place intensity rows, stably sorted
 * by `cdi` descending. Throws on malformed CSV, rows with fewer than 10 columns,
 * or invalid required numeric/suspect fields.
 */
export function projectDyfiPlaces(text: string): DyfiPlaces {
  const rows = parseCsvRows(text);
  const places: DyfiPlace[] = rows.map((row) => {
    if (row.length < 10) {
      throw new Error(`DYFI row has ${row.length} columns; expected at least 10.`);
    }
    const place = formatDyfiPlace(row[0] ?? '', row[8] ?? '', row[9] ?? '');
    const cdi = requiredNum(row[1], 'CDI');
    const responses = requiredNonNegInt(row[2], 'responses');
    const distance_km = requiredNum(row[3], 'hypocentral distance');
    const latitude = requiredNum(row[4], 'latitude');
    const longitude = requiredNum(row[5], 'longitude');
    const suspect = requiredNonNegInt(row[6], 'suspect flag');
    const stdDev = num(row[7]);

    return {
      place,
      cdi,
      responses,
      distance_km,
      latitude,
      longitude,
      ...maybe('std_dev', stdDev),
      ...(suspect > 0 ? { suspect: true as const } : {}),
    };
  });

  const sorted = places.toSorted((a, b) => b.cdi - a.cdi);
  return {
    place_count: sorted.length,
    response_count: sorted.reduce((sum, row) => sum + row.responses, 0),
    places: sorted,
  };
}

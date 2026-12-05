/**
 * @fileoverview Shared USGS event page URL extraction and validation for event_id inputs.
 * @module services/usgs/event-id
 */

import { isEmscEventId } from '../emsc/emsc-service.js';

const USGS_EVENT_HOST = 'earthquake.usgs.gov';
const ACCEPTED_URL_FORM = 'https://earthquake.usgs.gov/earthquakes/eventpage/<id>';
const INVALID_URL_MESSAGE = `Invalid USGS event URL. Use a plain USGS or EMSC event ID, or a USGS event page URL of the form ${ACCEPTED_URL_FORM}.`;
const EMSC_IN_USGS_URL_MESSAGE = `EMSC event IDs cannot be wrapped in a USGS event page URL. Pass the EMSC ID directly (e.g. "20190706_0000043"), or use a USGS event page URL of the form ${ACCEPTED_URL_FORM}.`;

// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional check to reject ASCII control bytes before WHATWG URL parsing strips them
const CONTROL_CHAR = /[\u0000-\u001f\u007f]/;
const WHITESPACE_OR_BACKSLASH = /[\s\\]/;
const HOST_TOKEN_DELIMITER = /[/?#:\\\s]/;
const VALID_USGS_URL_EVENT_ID = /^[A-Za-z0-9_-]+$/;

/**
 * Whether a schemeless input targets `earthquake.usgs.gov` (bare host or host followed by
 * path, port, query, fragment, whitespace, or backslash). Uses WHATWG URL parsing when valid
 * and exact leading-token equality when `new URL` rejects invalid host characters.
 */
function isSchemelessUsgsUrl(raw: string): boolean {
  try {
    return new URL(`https://${raw}`).hostname === USGS_EVENT_HOST;
  } catch {
    return raw.toLowerCase().split(HOST_TOKEN_DELIMITER, 1)[0] === USGS_EVENT_HOST;
  }
}

/** Discriminated result of parsing an `event_id` input. */
export type ParseEventIdResult = { ok: true; eventId: string } | { ok: false; message: string };

/**
 * Normalize an `event_id` input, extracting `<id>` from a USGS event page URL
 * (`earthquake.usgs.gov/earthquakes/eventpage/<id>`, with `https://`, `http://`, or
 * no scheme, optional tab path, query, or fragment, and case-insensitive host).
 *
 * Plain non-URL IDs pass through trimmed. URL-like inputs (containing `://` or
 * targeting `earthquake.usgs.gov`, case-insensitively) that do not match the
 * accepted USGS event page form return `{ ok: false, message }` naming the accepted form.
 */
export function parseEventId(raw: string): ParseEventIdResult {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: 'Provide a nonblank event ID from a feed or search result.' };
  }

  const lower = trimmed.toLowerCase();
  const schemeIndex = trimmed.indexOf('://');
  const isUrlLike = schemeIndex !== -1 || isSchemelessUsgsUrl(trimmed);
  if (!isUrlLike) {
    return { ok: true, eventId: trimmed };
  }

  if (CONTROL_CHAR.test(trimmed)) {
    return { ok: false, message: INVALID_URL_MESSAGE };
  }

  let afterScheme: string;
  let candidateUrl: string;
  if (schemeIndex !== -1) {
    const scheme = lower.slice(0, schemeIndex);
    if (scheme !== 'https' && scheme !== 'http') {
      return { ok: false, message: INVALID_URL_MESSAGE };
    }
    afterScheme = trimmed.slice(schemeIndex + 3);
    candidateUrl = trimmed;
  } else {
    afterScheme = trimmed;
    candidateUrl = `https://${trimmed}`;
  }

  let queryOrHashIndex = afterScheme.length;
  for (const sep of ['?', '#']) {
    const idx = afterScheme.indexOf(sep);
    if (idx !== -1 && idx < queryOrHashIndex) queryOrHashIndex = idx;
  }

  const authorityAndPath = afterScheme.slice(0, queryOrHashIndex);
  if (WHITESPACE_OR_BACKSLASH.test(authorityAndPath)) {
    return { ok: false, message: INVALID_URL_MESSAGE };
  }

  const slashIndex = authorityAndPath.indexOf('/');
  if (slashIndex === -1) {
    return { ok: false, message: INVALID_URL_MESSAGE };
  }

  // Exact host match rejects non-USGS hosts, userinfo (user:pass@), and any explicit
  // port (:8443, :443, :80, or bare trailing :) that WHATWG URL would silently normalize.
  const rawAuthority = authorityAndPath.slice(0, slashIndex);
  if (rawAuthority.toLowerCase() !== USGS_EVENT_HOST) {
    return { ok: false, message: INVALID_URL_MESSAGE };
  }

  const rawPath = authorityAndPath.slice(slashIndex);
  const rawSegments = rawPath.split('/');
  if (
    rawSegments.length < 4 ||
    rawSegments[1] !== 'earthquakes' ||
    rawSegments[2] !== 'eventpage'
  ) {
    return { ok: false, message: INVALID_URL_MESSAGE };
  }

  // Reject malformed percent-encoding or dot-segments anywhere in the path before
  // WHATWG URL normalization collapses `/foo/../` or `%2e%2e`.
  let decodedId = '';
  for (let i = 1; i < rawSegments.length; i++) {
    const segment = rawSegments[i];
    if (segment === undefined) return { ok: false, message: INVALID_URL_MESSAGE };
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return { ok: false, message: INVALID_URL_MESSAGE };
    }
    if (decoded === '.' || decoded === '..') {
      return { ok: false, message: INVALID_URL_MESSAGE };
    }
    if (i === 3) decodedId = decoded;
  }

  if (!VALID_USGS_URL_EVENT_ID.test(decodedId)) {
    return { ok: false, message: INVALID_URL_MESSAGE };
  }

  if (isEmscEventId(decodedId)) {
    return { ok: false, message: EMSC_IN_USGS_URL_MESSAGE };
  }

  let parsed: URL;
  try {
    parsed = new URL(candidateUrl);
  } catch {
    return { ok: false, message: INVALID_URL_MESSAGE };
  }

  if (
    (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
    parsed.hostname !== USGS_EVENT_HOST ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.port !== '' ||
    !parsed.pathname.startsWith('/earthquakes/eventpage/')
  ) {
    return { ok: false, message: INVALID_URL_MESSAGE };
  }

  return { ok: true, eventId: decodedId };
}

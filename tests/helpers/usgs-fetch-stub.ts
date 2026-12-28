/**
 * @fileoverview Fixture readers and a fetch stub for the USGS single-event path: serves the event's detail
 * capture and, per product type, a content-file capture or a custom responder. Every
 * requested URL is recorded so tests can assert the exact upstream traffic.
 * @module tests/helpers/usgs-fetch-stub
 */

import { readFileSync } from 'node:fs';
import { vi } from 'vitest';

/** Read a capture trimmed from a live USGS response. */
export const fixture = (name: string) =>
  readFileSync(new URL(`../fixtures/usgs/${name}`, import.meta.url), 'utf8');

/** A SeismicPortal capture — `<unid>.json` is the by-unid response, `.search.json` a query page. */
export const emscFixture = (name: string) =>
  readFileSync(new URL(`../fixtures/emsc/${name}`, import.meta.url), 'utf8');

/** A fixture file name served as a 200, or a function answering the request. */
export type Responder = string | ((url: URL, init?: RequestInit) => Response | Promise<Response>);

/** Responders keyed by content path within the product, e.g. `json/alerts.json`. */
export type ContentFiles = Readonly<Record<string, Responder>>;

/** The PAGER content files the `pager` group reads, served from `<eventId>.pager.<file>.json`. */
export const pagerFiles = (eventId: string): ContentFiles => ({
  'json/alerts.json': `${eventId}.pager.alerts.json`,
  'json/exposures.json': `${eventId}.pager.exposures.json`,
  'json/comments.json': `${eventId}.pager.comments.json`,
});

/** Build one version entry for a captured OAF history. */
export function oafRevision(
  version: number,
  metadata: { updateTime?: number | undefined; status?: string } = { updateTime: version },
) {
  return {
    ...metadata,
    contents: {
      'forecast.json': {
        url: `https://earthquake.usgs.gov/product/oaf/us6000u18k/us/${version}/forecast.json`,
      },
    },
  };
}

/**
 * Stub `fetch` for one event. `products` maps a product type (`phase-data`, `oaf`,
 * `losspager`, `dyfi`, `shake-alert`) to one responder for every content file, or to responders per content
 * path. Pass `superseded` to answer `includesuperseded=true` event queries separately from
 * the default single-event response. Any other URL rejects and is still recorded.
 */
export function stubUsgsEvent(
  eventId: string,
  products: Partial<
    Record<'phase-data' | 'oaf' | 'losspager' | 'dyfi' | 'shake-alert', Responder | ContentFiles>
  > = {},
  detail: Responder = `${eventId}.detail.json`,
  superseded?: Responder,
) {
  const urls: string[] = [];
  const byType = new Map(Object.entries(products));
  const answer = (responder: Responder, url: URL, init?: RequestInit) =>
    typeof responder === 'string'
      ? new Response(fixture(responder), { status: 200 })
      : responder(url, init);
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    urls.push(url.href);
    if (url.pathname === '/fdsnws/event/1/query' && url.searchParams.get('eventid') === eventId) {
      if (url.searchParams.get('includesuperseded') === 'true') {
        if (superseded !== undefined) return answer(superseded, url, init);
        throw new Error(`unexpected superseded fetch ${url.href}`);
      }
      return answer(detail, url, init);
    }
    // /product/<type>/<code>/<source>/<version>/<content path>
    const [, root, productType = '', , , , ...contentPath] = url.pathname.split('/');
    const entry = root === 'product' ? byType.get(productType) : undefined;
    const responder =
      entry === undefined || typeof entry === 'string' || typeof entry === 'function'
        ? entry
        : entry[contentPath.join('/')];
    if (responder !== undefined) return answer(responder, url, init);
    throw new Error(`unexpected fetch ${url.href}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, urls };
}

/** A fetch that never settles until its signal aborts, as a hung upstream behaves. */
export function hang(_url?: string | URL | Request, init?: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const fail = () => reject(init?.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    if (init?.signal?.aborted) fail();
    else init?.signal?.addEventListener('abort', fail, { once: true });
  });
}

/** Hang until aborted, recording how long the attempt ran before abort. */
export function timedHang(durations: number[], init?: RequestInit): Promise<Response> {
  const startedAt = Date.now();
  return new Promise<Response>((_resolve, reject) => {
    const fail = () => {
      durations.push(Date.now() - startedAt);
      reject(init?.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    if (init?.signal?.aborted) fail();
    else init?.signal?.addEventListener('abort', fail, { once: true });
  });
}

/** Wait `delayMs` before resolving, rejecting early if the attempt signal aborts. */
export function delayedResponse(
  delayMs: number,
  build: () => Response,
  init?: RequestInit,
): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const fail = () => {
      clearTimeout(timer);
      reject(init?.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      init?.signal?.removeEventListener('abort', fail);
      resolve(build());
    }, delayMs);
    if (init?.signal?.aborted) fail();
    else init?.signal?.addEventListener('abort', fail, { once: true });
  });
}

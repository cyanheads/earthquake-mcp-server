/**
 * @fileoverview Shared type-filter guidance for USGS and EMSC results, with
 * the renderer both tools' content[] trailers use for notices.
 * @module mcp-server/tools/vocabulary-notice
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import type { EarthquakeQueryParams, UsgsVocabulary } from '@/services/usgs/types.js';
import { getUsgsService } from '@/services/usgs/usgs-service.js';

/**
 * Split a comma-separated `event_type` value into its checked members. USGS ignores empty
 * segments alongside real members (e.g. `earthquake,`, `,earthquake`, `earthquake,,explosion`),
 * so skip them when non-empty members exist; an all-empty value (e.g. `,`) keeps its empty
 * segments when `keepAllEmpty` is true (zero-result path).
 */
function eventTypeMembers(eventType: string | undefined, keepAllEmpty: boolean): string[] {
  if (eventType == null) return [];
  const members = eventType.split(',');
  const nonEmpty = members.filter((member) => member.length > 0);
  if (nonEmpty.length > 0) return nonEmpty;
  return keepAllEmpty ? members : [];
}

/**
 * The checked values a query sends, in input order. USGS reads `eventtype` as a
 * comma-separated list whose members it does not trim (`buildQueryParams` trims them before
 * sending), and `magnitudetype` and `producttype` as one value each.
 */
function checkedValues(
  params: EarthquakeQueryParams,
): { field: string; kind: string; list: keyof UsgsVocabulary; values: string[] }[] {
  const one = (value: string | undefined) => (value != null ? [value] : []);
  return [
    {
      field: 'event_type',
      kind: 'event',
      list: 'eventtypes',
      values: eventTypeMembers(params.eventType, true),
    },
    {
      field: 'magnitude_type',
      kind: 'magnitude',
      list: 'magnitudetypes',
      values: one(params.magnitudeType),
    },
    {
      field: 'product_type',
      kind: 'product',
      list: 'producttypes',
      values: one(params.productType),
    },
  ];
}

/** A value with case and the separators `-`, `_`, and space ignored. */
const fold = (value: string) => value.toLowerCase().replace(/[-_ ]/g, '');

/**
 * Sentences naming each checked value the vocabulary does not list, each with the listed
 * values it equals once case and separators are ignored; undefined when every value is
 * listed. Listed-ness ignores case alone, as USGS matching does: `quarry_blast` is listed
 * beside `quarry blast`, and `moment_tensor` is not. Values are quoted as JSON strings.
 */
export function unlistedValueSentences(
  params: EarthquakeQueryParams,
  vocabulary: UsgsVocabulary,
): string | undefined {
  const sentences: string[] = [];
  for (const { field, kind, list, values } of checkedValues(params)) {
    if (values.length === 0) continue;
    const listed = new Set(vocabulary[list].map((value) => value.toLowerCase()));
    const byFold = Map.groupBy(vocabulary[list], fold);
    for (const value of new Set(values)) {
      if (listed.has(value.toLowerCase())) continue;
      const likely = byFold.get(fold(value)) ?? [];
      const suggestion =
        likely.length > 0
          ? `; did you mean ${likely.map((match) => JSON.stringify(match)).join(' or ')}?`
          : '.';
      sentences.push(
        `${field} ${JSON.stringify(value)} is not a listed USGS ${kind} type${suggestion}`,
      );
    }
  }
  if (sentences.length === 0) return;
  return `${sentences.join(' ')} USGS matches an unlisted value against no events.`;
}

/**
 * The vocabulary sentences for a zero USGS result, or undefined: when the query sent none of
 * the checked filters (no lookup runs), when every value is listed, or when the vocabulary
 * could not be read before `deadline`, the epoch-ms end of the call's budget. Caller
 * cancellation propagates.
 */
export async function unlistedValueNotice(
  params: EarthquakeQueryParams,
  ctx: Context,
  deadline: number,
): Promise<string | undefined> {
  if (params.eventType == null && params.magnitudeType == null && params.productType == null) {
    return;
  }
  const vocabulary = await getUsgsService().getVocabulary(ctx, deadline);
  return vocabulary && unlistedValueSentences(params, vocabulary);
}

/**
 * The vocabulary sentences for unlisted non-empty members of a comma-separated `event_type`
 * on a nonzero USGS count or first search page. Returns undefined without any lookup when
 * `eventType` has no comma or no non-empty members, when every non-empty member is listed,
 * or when the vocabulary could not be read before `deadline`. Caller cancellation propagates.
 */
export async function unlistedEventTypeListNotice(
  eventType: string | undefined,
  ctx: Context,
  deadline: number,
): Promise<string | undefined> {
  if (eventType == null || !eventType.includes(',')) return;
  if (eventTypeMembers(eventType, false).length === 0) return;
  const vocabulary = await getUsgsService().getVocabulary(ctx, deadline);
  return vocabulary && unlistedValueSentences({ eventType }, vocabulary);
}

/** Suggest an alternate spelling without inferring why EMSC found no matches. */
export function emscMagnitudeCaseNotice(magnitudeType: string | undefined): string | undefined {
  if (magnitudeType === undefined) return;
  const lowercase = magnitudeType.toLowerCase();
  if (lowercase === 'mww') {
    return 'EMSC has no "mww" magnitude_type and matches types case-sensitively. Try "mw" for moment magnitude.';
  }
  if (lowercase === magnitudeType) return;
  return `EMSC matches magnitude_type case-sensitively. Try ${JSON.stringify(lowercase)} if you meant the lowercase type.`;
}

/** Escape caller-supplied text when rendering a raw notice as a content[] blockquote. */
export function renderNotice(notice: string): string {
  return `> ${escapeMarkdownInline(notice)}`;
}

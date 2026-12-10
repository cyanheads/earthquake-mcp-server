/**
 * @fileoverview Recovers the last published origin of a deleted USGS event after a 409.
 * @module services/usgs/deleted-event
 */
import { type Context, z } from '@cyanheads/mcp-ts-core';
import { McpError, notFound } from '@cyanheads/mcp-ts-core/errors';
import { fetchWithTimeout } from '@cyanheads/mcp-ts-core/utils';
import { isCancellation, makeReqCtx, readResponseText } from '../upstream-call.js';

const DeletedFeature = z.object({
  type: z.literal('Feature'),
  id: z.string(),
  geometry: z.object({
    type: z.literal('Point'),
    coordinates: z
      .tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)])
      .rest(z.unknown()),
  }),
  properties: z.object({
    status: z.literal('deleted'),
    ids: z.string().nullish(),
    time: z.number().pipe(z.coerce.date()),
    mag: z.number().nullish(),
    magType: z.string().trim().min(1).nullish(),
  }),
});

/** A failed enrichment preserves the original deletion. Caller cancellation propagates. */
export async function deletedEventError(
  url: string,
  eventId: string,
  ctx: Context,
  budgetMs: number,
): Promise<McpError> {
  const generic = notFound('This earthquake event was deleted by USGS.', {
    reason: 'event_deleted',
    retryable: false,
    eventId,
  });
  ctx.signal?.throwIfAborted();
  if (budgetMs <= 0) return generic;
  const tombstoneUrl = new URL(url);
  tombstoneUrl.searchParams.set('includedeleted', 'true');
  try {
    const response = await fetchWithTimeout(
      tombstoneUrl.href,
      budgetMs,
      makeReqCtx('UsgsService.deletedEvent', ctx),
      {
        signal: ctx.signal,
        headers: { Accept: 'application/json' },
      },
    );
    const parsed = DeletedFeature.safeParse(JSON.parse(await readResponseText(response, 'USGS')));
    if (!parsed.success) return generic;
    const { id, properties, geometry } = parsed.data;
    if (
      ![id, ...(properties.ids?.split(',') ?? [])].some(
        (alias) => alias.trim().toLowerCase() === eventId.toLowerCase(),
      )
    )
      return generic;
    const [longitude, latitude] = geometry.coordinates;
    const time = properties.time.toISOString();
    const magnitude = properties.mag;
    const magnitudeType = properties.magType;
    const facts = [`time ${time}`, `latitude ${latitude}`, `longitude ${longitude}`];
    if (magnitude != null) facts.push(`magnitude ${magnitude}`);
    if (magnitudeType != null) facts.push(`magnitude type ${magnitudeType}`);
    const recovery = {
      hint: `Search earthquake_search_events within five minutes of ${time} with latitude=${latitude}, longitude=${longitude}, and radius_km=100 for a possible replacement event.`,
    };
    return notFound(`This earthquake event was deleted by USGS (${facts.join(', ')}).`, {
      reason: 'event_deleted',
      retryable: false,
      time,
      latitude,
      longitude,
      ...(magnitude != null ? { magnitude } : {}),
      ...(magnitudeType != null ? { magnitude_type: magnitudeType } : {}),
      recovery,
    });
  } catch (err) {
    if (isCancellation(err, ctx)) throw err;
    if (err instanceof McpError || err instanceof SyntaxError) return generic;
    throw err;
  }
}

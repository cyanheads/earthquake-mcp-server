/**
 * @fileoverview Tool definition for fetching full detail for one earthquake event by USGS
 * event ID or EMSC unid.
 * @module mcp-server/tools/definitions/earthquake-get-event.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import {
  AftershockForecastSchema,
  AftershockForecastsSchema,
  CityShakingSchema,
  DyfiPlacesSchema,
  EarthquakeDetailSchema,
  EarthquakeEventSchema,
  EventArrivalSchema,
  EventMagnitudeSchema,
  EventMomentTensorSchema,
  EventOriginSchema,
  EventTextSchema,
  FeltReportsUnavailableSchema,
  formatEvent,
  formatEventDetail,
  formatEventIncludes,
  PagerEstimatesSchema,
  PagerVersionsSchema,
  ShakeAlertSchema,
  UnavailableIncludeSchema,
} from '@/mcp-server/tools/schemas.js';
import {
  type FeltReportStatus,
  getEmscService,
  isEmscEventId,
} from '@/services/emsc/emsc-service.js';
import { parseEventId } from '@/services/usgs/event-id.js';
import {
  EVENT_INCLUDE_GROUPS,
  type ForecastVersion,
  type PagerVersion,
} from '@/services/usgs/types.js';
import { getUsgsService, type UsgsService } from '@/services/usgs/usgs-service.js';

export const earthquakeGetEvent = tool('earthquake_get_event', {
  title: 'Get Earthquake Event Detail',
  description:
    'Get an event by USGS ID, USGS event page URL or EMSC unid from earthquake_get_feed or earthquake_search_events. USGS associated_ids also work. USGS detail can include PAGER, ShakeMap, DYFI, focal mechanism, ground failure, preferred origin, finite-fault models, sequence, links, notices and observed impacts. Small automatic events often have only origin quality. Large reviewed events usually have more. EMSC can return emsc_felt_reports and opt-in moment_tensors. Use include for additional data.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    event_id: z
      .string()
      .trim()
      .min(1, 'Provide a nonblank event ID from a feed or search result.')
      .transform((value, ctx) => {
        const parsed = parseEventId(value);
        if (!parsed.ok) {
          ctx.addIssue({ code: 'custom', message: parsed.message });
          return z.NEVER;
        }
        return parsed.eventId;
      })
      .describe(
        'USGS ID (e.g. us6000sznj), USGS event page URL (https://earthquake.usgs.gov/earthquakes/eventpage/<id>, optional tab path, query or fragment), or EMSC origin date plus seven-digit ID (e.g. 20190706_0000043).',
      ),
    include: z
      .array(z.enum(EVENT_INCLUDE_GROUPS))
      .optional()
      .describe(
        'Omit for the default response. EMSC supports moment_tensors through a separate lookup. For USGS, origins, moment_tensors and summary require no extra download. Magnitudes and arrivals share a download. Forecasts add one per version. PAGER adds loss, exposure and regional context files. Each of dyfi_places, city_shaking and shake_alert can add a download. The two place lists can be large.',
      ),
    forecast_version: z
      .enum(['latest', 'first', 'all'])
      .optional()
      .describe(
        'Requires aftershock_forecast in include. latest (default): preferred forecast. first or all add history lookup latency: first returns the earliest published revision; all returns chronological aftershock_forecasts.',
      ),
    pager_version: z
      .enum(['latest', 'first', 'all'])
      .optional()
      .describe(
        'Requires pager in include. latest (default): preferred estimates. first and all add a history lookup. first: earliest non-pending estimates. all: chronological pager_versions without loss or exposure downloads.',
      ),
  }),

  output: z.object({
    event: EarthquakeEventSchema.describe('Full earthquake event detail.'),
    feltReportsUnavailable: FeltReportsUnavailableSchema,
    detail: EarthquakeDetailSchema.optional().describe(
      'Available USGS analysis product fields. Omitted products or fields do not imply zero impact.',
    ),
    origins: z
      .array(EventOriginSchema)
      .optional()
      .describe('All contributed origins, preferred first, if requested and published.'),
    magnitudes: z
      .array(EventMagnitudeSchema)
      .optional()
      .describe('Magnitude solutions from preferred phase data, in source order.'),
    moment_tensors: z
      .array(EventMomentTensorSchema)
      .optional()
      .describe(
        'Every contributed moment tensor, preferred first, if requested and published. Depths and planes can disagree between solutions.',
      ),
    arrivals: z
      .array(EventArrivalSchema)
      .optional()
      .describe('All phase arrivals for the preferred origin, nearest first.'),
    aftershock_forecast: AftershockForecastSchema.optional().describe(
      'USGS Operational Aftershock Forecast for latest or first.',
    ),
    aftershock_forecasts: AftershockForecastsSchema.optional(),
    pager: PagerEstimatesSchema.optional().describe(
      'PAGER losses, population exposure and regional context for latest or first. Estimates change with revisions.',
    ),
    pager_versions: PagerVersionsSchema.optional().describe(
      'PAGER history, oldest first, when pager is requested with pager_version all.',
    ),
    dyfi_places: DyfiPlacesSchema.optional().describe(
      'Unpaged DYFI intensities by place, highest CDI first, if requested and published.',
    ),
    summary: z
      .array(EventTextSchema.describe('One USGS summary text.'))
      .optional()
      .describe(
        "USGS's written summaries (key points, tectonic summary) in USGS order, if requested and published.",
      ),
    city_shaking: CityShakingSchema.optional().describe(
      'All cities in the preferred PAGER model, which can lag ShakeMap. Independent of pager_version. Lists can be large.',
    ),
    shake_alert: ShakeAlertSchema.optional().describe(
      'US West Coast ShakeAlert summary. Issuance and estimated warning times cannot establish individual delivery.',
    ),
    unavailable_includes: z
      .array(UnavailableIncludeSchema)
      .optional()
      .describe('Missing requested groups and reasons; omitted if all were returned.'),
  }),

  errors: [
    {
      reason: 'invalid_forecast_version',
      code: JsonRpcErrorCode.ValidationError,
      when: 'forecast_version was provided without "aftershock_forecast" in include.',
      retryable: false,
      recovery:
        'Include "aftershock_forecast" in the include array when setting forecast_version, or omit forecast_version.',
    },
    {
      reason: 'invalid_pager_version',
      code: JsonRpcErrorCode.ValidationError,
      when: 'pager_version was provided without "pager" in include.',
      retryable: false,
      recovery:
        'Include "pager" in the include array when setting pager_version, or omit pager_version.',
    },
    {
      reason: 'event_deleted',
      code: JsonRpcErrorCode.NotFound,
      when: 'USGS reports that the requested event was deleted.',
      retryable: false,
      recovery:
        'Search earthquake_search_events around the same time and location for a possible replacement event.',
    },
    {
      reason: 'not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'No USGS or EMSC event matches the provided event_id.',
      recovery:
        'Verify the event ID from a feed or search result. USGS IDs are network-specific strings like "us6000sznj" or "hv74966427"; EMSC IDs are an origin date and seven-digit sequence like "20190706_0000043".',
    },
    {
      reason: 'source_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The USGS or EMSC event API returns a 5xx, serves HTML or an unreadable body, or is unreachable.',
      retryable: true,
      recovery:
        'Retry after a short delay. The same event also appears in earthquake_search_events results (source=emsc for an EMSC ID), and a recent USGS event in earthquake_get_feed results, which carry the normalized record without the products.',
    },
    {
      reason: 'source_timeout',
      code: JsonRpcErrorCode.Timeout,
      when: 'The USGS or EMSC event API did not answer before the request deadline.',
      retryable: true,
      recovery:
        'Retry the same event ID — a single-event lookup carries no filters to reduce. If it keeps timing out, read the event from an earthquake_search_events result (source=emsc for an EMSC ID).',
    },
  ],

  async handler(input, ctx) {
    if (input.forecast_version !== undefined && !input.include?.includes('aftershock_forecast')) {
      throw ctx.fail(
        'invalid_forecast_version',
        'forecast_version requires "aftershock_forecast" in include.',
        {
          ...ctx.recoveryFor('invalid_forecast_version'),
        },
      );
    }
    if (input.pager_version !== undefined && !input.include?.includes('pager')) {
      throw ctx.fail('invalid_pager_version', 'pager_version requires "pager" in include.', {
        ...ctx.recoveryFor('invalid_pager_version'),
      });
    }

    ctx.log.info('Fetching earthquake event detail', { event_id: input.event_id });

    const emsc = isEmscEventId(input.event_id);
    const versions: [pagerVersion?: PagerVersion | undefined, forecastVersion?: ForecastVersion] =
      input.forecast_version !== undefined
        ? [input.pager_version, input.forecast_version]
        : input.pager_version !== undefined
          ? [input.pager_version]
          : [];
    let result: Awaited<ReturnType<UsgsService['getEvent']>> & FeltReportStatus;
    try {
      result = emsc
        ? await getEmscService().getEvent(input.event_id, ctx, input.include ?? [])
        : await getUsgsService().getEvent(input.event_id, ctx, input.include ?? [], ...versions);
    } catch (err) {
      if (err instanceof McpError && err.data?.reason === 'event_deleted') {
        if (err.data.recovery) throw err;
        throw ctx.fail('event_deleted', err.message, { ...ctx.recoveryFor('event_deleted') });
      }
      if (err instanceof McpError && err.code === JsonRpcErrorCode.NotFound) {
        throw ctx.fail(
          'not_found',
          `No earthquake event found for ID "${input.event_id}". Verify the ID from a feed or search result.`,
          { ...ctx.recoveryFor('not_found') },
        );
      }
      if (err instanceof McpError && err.code === JsonRpcErrorCode.ServiceUnavailable) {
        throw ctx.fail(
          'source_unavailable',
          err.message,
          {
            ...ctx.recoveryFor('source_unavailable'),
            ...(err.data?.retryable === false
              ? {
                  retryable: false,
                  recovery: {
                    hint: emsc
                      ? "Do not retry this EMSC lookup: SeismicPortal does not implement it. The ID begins with the event's origin date (YYYYMMDD); find the same event in the USGS catalog with earthquake_search_events (source=usgs) on that date near its location, then look it up by its USGS ID."
                      : 'Do not retry this USGS lookup: it is not implemented upstream. Use earthquake_search_events with source=emsc to find the event by time and location.',
                  },
                }
              : {}),
          },
          { cause: err },
        );
      }
      // A timeout classifies as Timeout, not ServiceUnavailable — it needs its own
      // branch or it bypasses the contract and reaches the caller with no recovery hint.
      if (err instanceof McpError && err.code === JsonRpcErrorCode.Timeout) {
        throw ctx.fail('source_timeout', err.message, {
          ...ctx.recoveryFor('source_timeout'),
        });
      }
      throw err;
    }

    ctx.log.info('Event fetched', {
      event_id: input.event_id,
      magnitude: result.event.magnitude,
      place: result.event.place,
      products: result.detail != null ? Object.keys(result.detail) : [],
      unavailable_includes: result.unavailable_includes ?? [],
    });

    return result;
  },

  format: (result) => {
    const lines = [
      ...formatEvent(result.event),
      ...(result.feltReportsUnavailable
        ? ['**EMSC-CSEM felt reports unavailable.** Retry to retrieve the count.']
        : []),
      ...formatEventDetail(result.detail),
      ...formatEventIncludes(result),
    ];
    return [{ type: 'text', text: lines.join('\n') }];
  },
});

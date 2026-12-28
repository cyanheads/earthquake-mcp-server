/**
 * @fileoverview USGS ShakeAlert post-event summary and product status.
 * @module services/usgs/shake-alert
 */

import { z } from '@cyanheads/mcp-ts-core';
import { maybe, nonBlank, productUpdateTimeIso } from './product-fields.js';
import type { ShakeAlert, UsgsProduct } from './types.js';

const InitialAlertSchema = z.object({
  elapsed: z.number(),
  magnitude: z.number(),
  num_stations: z.number().nullish(),
});

const SummarySchema = z.object({
  properties: z.object({
    announcement: z.string().nullish(),
    wea_report: z.string().nullish(),
  }),
  alerts: z.array(z.object({ id: z.string(), properties: z.unknown() })).nullish(),
  initial_alert: z.object({ properties: z.unknown() }).nullish(),
  cities: z
    .object({
      features: z.array(
        z.object({
          properties: z.object({
            name: z.string().min(1),
            citydist: z.number(),
            warning_time: z.number(),
            mmi: z.union([z.number(), z.string().trim().min(1).pipe(z.coerce.number<string>())]),
          }),
        }),
      ),
    })
    .nullish(),
});

/** A MISSED product can publish only a status, review and timestamp. */
export function shakeAlertMetadata(product: UsgsProduct): ShakeAlert {
  return {
    ...maybe('status', nonBlank(product.status)),
    ...maybe('review_status', nonBlank(product.properties?.['review-status'])),
    ...maybe('version_updated', productUpdateTimeIso(product.updateTime)),
  };
}

/** Both layouts advertise version 1.0. Select the initial collection by ID before the legacy field. */
export function projectShakeAlert(text: string, product: UsgsProduct): ShakeAlert {
  const summary = SummarySchema.parse(JSON.parse(text));
  const result: ShakeAlert = {
    ...shakeAlertMetadata(product),
    ...maybe('announcement', nonBlank(summary.properties.announcement)),
    ...maybe('phone_alerts', nonBlank(summary.properties.wea_report)),
  };
  const first =
    summary.alerts?.find((entry) => entry.id === 'initialAlertCollection') ?? summary.initial_alert;
  if (first) {
    const initial = InitialAlertSchema.parse(first.properties);
    result.initial_alert = {
      seconds_after_origin: initial.elapsed,
      magnitude: initial.magnitude,
      ...maybe('num_stations', initial.num_stations ?? undefined),
    };
  }
  if (summary.cities) {
    result.cities = summary.cities.features.map(({ properties }) => ({
      name: properties.name,
      distance_km: properties.citydist,
      warning_time_s: properties.warning_time,
      mmi: properties.mmi,
    }));
  }
  return result;
}

/**
 * @fileoverview Validate EMSC-CSEM felt reports and moment tensors before attaching them to events.
 * @module services/emsc/emsc-products
 */

import { z } from '@cyanheads/mcp-ts-core';
import { isJsonObject, malformedResponse, parseJsonBody } from '../upstream-call.js';
import { maybe } from '../usgs/product-fields.js';
import type { EventMomentTensor, NodalPlane } from '../usgs/types.js';

const feltCollection = z.object({
  type: z.literal('FeatureCollection'),
  metadata: z.object({ count: z.int().nonnegative() }).optional(),
  features: z.array(
    z.object({
      properties: z.object({ eventid: z.string(), feltreportCount: z.int().nonnegative() }),
    }),
  ),
});

/** Only an explicit count is a measurement. HTTP 204 means none of the requested IDs was listed. */
export function readFeltReports(
  text: string,
  status: number,
  ids: ReadonlySet<string>,
): Map<string, number> {
  const counts = new Map<string, number>();
  if (status === 204) return counts;
  const result = feltCollection.safeParse(parseJsonBody(text, 'EMSC', isJsonObject));
  if (!result.success) throw malformedResponse('EMSC');
  const { features, metadata } = result.data;
  if (metadata && metadata.count !== features.length) throw malformedResponse('EMSC');
  for (const { properties } of features) {
    const id = properties.eventid.slice(properties.eventid.lastIndexOf('/') + 1);
    if (!ids.has(id) || counts.has(id)) throw malformedResponse('EMSC');
    counts.set(id, properties.feltreportCount);
  }
  return counts;
}

const value = z.number().optional();
const tensorRows = z
  .array(
    z.object({
      ev_unid: z.string(),
      full_count: z.int().positive().optional(),
      mt_preferred: z.boolean(),
      mt_id: z.int().optional(),
      mt_source_catalog: z.string().min(1).optional(),
      mt_mw: value,
      mt_depth: value,
      mt_per_dc: z.number().min(0).max(100).optional(),
      mt_m0: value,
      mt_m0_exp: z.int().optional(),
      mt_strike_1: value,
      mt_dip_1: value,
      mt_rake_1: value,
      mt_strike_2: value,
      mt_dip_2: value,
      mt_rake_2: value,
    }),
  )
  .nonempty();

type Tensor = z.infer<typeof tensorRows>[number];

function plane(row: Tensor, n: 1 | 2): NodalPlane | undefined {
  const strike = row[`mt_strike_${n}`],
    dip = row[`mt_dip_${n}`],
    rake = row[`mt_rake_${n}`];
  if (strike === undefined || dip === undefined || rake === undefined) return;
  return { strike, dip, rake };
}

function projectTensor(row: Tensor): EventMomentTensor {
  const scalar =
    row.mt_m0 !== undefined && row.mt_m0_exp !== undefined
      ? row.mt_m0 * 10 ** row.mt_m0_exp
      : undefined;
  if (scalar !== undefined && !Number.isFinite(scalar)) throw malformedResponse('EMSC');
  return {
    is_preferred: row.mt_preferred,
    ...maybe('source', row.mt_source_catalog),
    ...maybe('code', row.mt_id?.toString()),
    ...(row.mt_mw === undefined ? {} : { magnitude: row.mt_mw, magnitude_type: 'Mw' }),
    ...maybe('derived_depth_km', row.mt_depth),
    ...maybe('scalar_moment_nm', scalar),
    ...maybe(
      'percent_double_couple',
      row.mt_per_dc === undefined ? undefined : row.mt_per_dc / 100,
    ),
    ...maybe('nodal_plane_1', plane(row, 1)),
    ...maybe('nodal_plane_2', plane(row, 2)),
  };
}

/** SeismicPortal returns an empty object for no tensors, otherwise an unsorted array. */
export function readMomentTensors(text: string, id: string): EventMomentTensor[] {
  const raw = parseJsonBody(
    text,
    'EMSC',
    (input): input is unknown[] | Record<string, unknown> =>
      Array.isArray(input) || isJsonObject(input),
  );
  if (!Array.isArray(raw) && Object.keys(raw).length === 0) return [];
  const result = tensorRows.safeParse(raw);
  if (!result.success) throw malformedResponse('EMSC');
  const rows = result.data;
  if (
    rows.some(
      (row) =>
        row.ev_unid !== id || (row.full_count !== undefined && row.full_count !== rows.length),
    )
  )
    throw malformedResponse('EMSC');
  return rows.map(projectTensor).sort((a, b) => Number(b.is_preferred) - Number(a.is_preferred));
}

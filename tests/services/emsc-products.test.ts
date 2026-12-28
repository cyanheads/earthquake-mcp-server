/**
 * @fileoverview Validate EMSC absence markers, row identity and partial tensor projections.
 * @module tests/services/emsc-products.test
 */
import { describe, expect, it } from 'vitest';
import { readFeltReports, readMomentTensors } from '@/services/emsc/emsc-products.js';

const id = '20260624_0000396';
const ids = new Set([id]);
const tensor = { ev_unid: id, mt_preferred: false };
const row = { properties: { eventid: `quakeml:eu.emsc/event/${id}`, feltreportCount: 1 } };
const collection = { type: 'FeatureCollection', features: [row] };

describe('SeismicPortal optional data', () => {
  it.each([
    '',
    'null',
    '[]',
    '{"error":"failed"}',
    '[{}]',
    JSON.stringify([{ ...tensor, full_count: 2 }]),
    JSON.stringify([{ ...tensor, mt_m0: 5, mt_m0_exp: 400 }]),
    JSON.stringify([{ ...tensor, mt_per_dc: 101 }]),
    JSON.stringify([{ ...tensor, mt_preferred: 'false' }]),
  ])('rejects malformed tensor payload %s', (text) => {
    expect(() => readMomentTensors(text, id)).toThrow('unexpected format');
  });
  it('preserves zeros and duplicate solutions without fabricating a preference or a plane', () => {
    const sparse = { ...tensor, mt_mw: 0, mt_m0: 3, mt_per_dc: 0, mt_strike_1: 0, mt_dip_1: 3 };
    const expected = {
      is_preferred: false,
      magnitude: 0,
      magnitude_type: 'Mw',
      percent_double_couple: 0,
    };
    expect(readMomentTensors(JSON.stringify([sparse, sparse]), id)).toStrictEqual([
      expected,
      expected,
    ]);
  });
  it.each([
    '',
    'null',
    '{}',
    '[]',
    JSON.stringify({ ...collection, metadata: { count: 2 } }),
    JSON.stringify({ ...collection, features: [row, row] }),
    JSON.stringify({
      ...collection,
      features: [{ properties: { eventid: `quakeml:eu.emsc/event/1${id}`, feltreportCount: 1 } }],
    }),
    ...[-1, 1.5, '0', null, undefined].map((feltreportCount) =>
      JSON.stringify({
        ...collection,
        features: [{ properties: { ...row.properties, feltreportCount } }],
      }),
    ),
  ])('rejects malformed felt-report payload %s', (text) => {
    expect(() => readFeltReports(text, 200, ids)).toThrow('unexpected format');
  });
});

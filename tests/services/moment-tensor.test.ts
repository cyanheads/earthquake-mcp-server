/**
 * @fileoverview Tests for the moment-tensor projections: the per-product solution rules that
 * `detail.moment_tensor` and the `moment_tensors` include rows share, tabled once at this
 * seam over shapes captured from live USGS events.
 * @module tests/services/moment-tensor.test
 */

import { describe, expect, it } from 'vitest';
import { projectMomentTensor, projectMomentTensors } from '@/services/usgs/moment-tensor.js';
import type { UsgsProduct } from '@/services/usgs/types.js';
import { fixture } from '../helpers/usgs-fetch-stub.js';

/** The products map of a trimmed single-event capture. */
const productsOf = (name: string): Record<string, UsgsProduct[] | undefined> =>
  JSON.parse(fixture(name)).properties.products;

/** The fields `detail.moment_tensor` takes from the preferred tensor's own solution. */
const DETAIL_FIELDS = [
  'scalar_moment_nm',
  'derived_depth_km',
  'magnitude',
  'magnitude_type',
  'percent_double_couple',
  'source',
  'version_updated',
  'nodal_plane_1',
  'nodal_plane_2',
] as const;

const pick = (value: object, keys: readonly string[]) =>
  Object.fromEntries(Object.entries(value).filter(([key]) => keys.includes(key)));

/** Planes for every tensor, as nc72282711's us Mww publishes them. */
const PLANES = {
  'nodal-plane-1-strike': '64',
  'nodal-plane-1-dip': '80',
  'nodal-plane-1-rake': '-13',
  'nodal-plane-2-strike': '157',
  'nodal-plane-2-dip': '77',
  'nodal-plane-2-rake': '-169',
};

/**
 * One product per shape USGS publishes, with the row each must project to. Values are
 * copied from live products: nc72282711 (us Mww, NC without planes or magnitude),
 * nn00914068 (NN without a scalar moment, double-couple as a percentage), and usb000h4jh
 * (a legacy NEIC tensor whose planes lack a rake and which carries no review status).
 */
const SHAPES: [string, UsgsProduct, Record<string, unknown>][] = [
  [
    'a complete us Mww',
    {
      source: 'us',
      code: 'us_b000s5tp_mww',
      updateTime: 1416621992000,
      properties: {
        'beachball-source': 'us',
        'derived-magnitude-type': 'Mww',
        'derived-magnitude': '6.1',
        'derived-depth': '11.5',
        'scalar-moment': '1730000000000000000',
        'percent-double-couple': '0.9444',
        'review-status': 'reviewed',
        ...PLANES,
      },
    },
    {
      source: 'us',
      solution_source: 'us',
      code: 'us_b000s5tp_mww',
      is_preferred: true,
      magnitude: 6.1,
      magnitude_type: 'Mww',
      derived_depth_km: 11.5,
      scalar_moment_nm: 1.73e18,
      percent_double_couple: 0.9444,
      nodal_plane_1: { strike: 64, dip: 80, rake: -13 },
      nodal_plane_2: { strike: 157, dip: 77, rake: -169 },
      review_status: 'reviewed',
      version_updated: '2014-11-22T02:06:32.000Z',
    },
  ],
  [
    'an NN Mwr with no scalar moment and a percentage double-couple',
    {
      source: 'nn',
      code: 'nn00914068',
      updateTime: 1776802396144,
      properties: {
        'beachball-source': 'NN',
        'derived-magnitude-type': 'Mwr',
        'derived-magnitude': '5.68',
        'derived-depth': '5',
        'percent-double-couple': '96.00',
        'review-status': 'reviewed',
        'nodal-plane-1-strike': '61.0',
        'nodal-plane-1-dip': '80.0',
        'nodal-plane-1-rake': '5.0',
        'nodal-plane-2-strike': '330.0',
        'nodal-plane-2-dip': '85.0',
        'nodal-plane-2-rake': '170.0',
      },
    },
    {
      source: 'nn',
      solution_source: 'NN',
      code: 'nn00914068',
      is_preferred: true,
      magnitude: 5.68,
      magnitude_type: 'Mwr',
      derived_depth_km: 5,
      percent_double_couple: 96,
      nodal_plane_1: { strike: 61, dip: 80, rake: 5 },
      nodal_plane_2: { strike: 330, dip: 85, rake: 170 },
      review_status: 'reviewed',
      version_updated: '2026-04-21T20:13:16.144Z',
    },
  ],
  [
    'an NC tensor with no planes, magnitude, or magnitude type',
    {
      source: 'nc',
      code: 'nc72282711_mt1',
      updateTime: 1486207769900,
      properties: {
        'beachball-source': 'NC',
        'derived-depth': '11',
        'scalar-moment': '1.323E+18',
        'percent-double-couple': '0.87',
        'review-status': 'reviewed',
      },
    },
    {
      source: 'nc',
      solution_source: 'NC',
      code: 'nc72282711_mt1',
      is_preferred: true,
      derived_depth_km: 11,
      scalar_moment_nm: 1.323e18,
      percent_double_couple: 0.87,
      review_status: 'reviewed',
      version_updated: '2017-02-04T11:29:29.900Z',
    },
  ],
  [
    'a legacy NEIC tensor whose planes publish no rake',
    {
      source: 'us',
      code: 'usb000h4jh-neic-mwc',
      properties: {
        'beachball-source': 'NEIC',
        'derived-depth': '639.50',
        'scalar-moment': '4.38E+21',
        'percent-double-couple': '82.65',
        'nodal-plane-1-strike': '14.74',
        'nodal-plane-1-dip': '80.66',
        'nodal-plane-2-strike': '177.22',
        'nodal-plane-2-dip': '9.78',
      },
    },
    {
      source: 'us',
      solution_source: 'NEIC',
      code: 'usb000h4jh-neic-mwc',
      is_preferred: true,
      derived_depth_km: 639.5,
      scalar_moment_nm: 4.38e21,
      percent_double_couple: 82.65,
    },
  ],
  [
    'one complete plane beside one missing its dip',
    {
      properties: { ...PLANES, 'nodal-plane-2-dip': undefined },
    },
    { is_preferred: true, nodal_plane_1: { strike: 64, dip: 80, rake: -13 } },
  ],
  [
    'published zeros, kept as zeros',
    {
      properties: {
        'derived-depth': '0',
        'percent-double-couple': '0',
        'nodal-plane-1-strike': '0',
        'nodal-plane-1-dip': '0',
        'nodal-plane-1-rake': '0',
      },
    },
    {
      is_preferred: true,
      derived_depth_km: 0,
      percent_double_couple: 0,
      nodal_plane_1: { strike: 0, dip: 0, rake: 0 },
    },
  ],
  [
    'blank and unparseable numbers, left out rather than zeroed',
    {
      properties: {
        'derived-magnitude': '',
        'derived-depth': ' ',
        'scalar-moment': 'n/a',
        'percent-double-couple': 'NaN',
        'nodal-plane-1-strike': 'Infinity',
        'nodal-plane-1-dip': '80',
        'nodal-plane-1-rake': '-13',
      },
    },
    { is_preferred: true },
  ],
  [
    'a product with no properties',
    { source: 'us', code: 'x' },
    { source: 'us', code: 'x', is_preferred: true },
  ],
];

describe('projectMomentTensor — detail.moment_tensor (characterization)', () => {
  it('takes metadata from a preferred tensor that publishes no planes, planes from the next', () => {
    // nc72282711: NC's preferred tensor publishes no planes and no magnitude; the us Mww
    // behind it supplies the first complete pair.
    expect(projectMomentTensor(productsOf('nc72282711.moment-tensors.detail.json'))).toEqual({
      scalar_moment_nm: 1.323e18,
      derived_depth_km: 11,
      percent_double_couple: 0.87,
      source: 'nc',
      version_updated: '2017-02-04T11:29:29.900Z',
      nodal_plane_1: { strike: 64, dip: 80, rake: -13 },
      nodal_plane_2: { strike: 157, dip: 77, rake: -169 },
      nodal_planes_from: {
        product: 'moment-tensor',
        source: 'us',
        code: 'us_b000s5tp_mww',
        version_updated: '2014-11-22T02:06:32.000Z',
      },
    });
  });
});

describe('one solution projection for the rows and detail.moment_tensor', () => {
  it.each(SHAPES)('projects %s', (_label, product, row) => {
    const products = { 'moment-tensor': [product] };
    expect(projectMomentTensors(products)).toEqual([row]);
    // A lone tensor supplies detail.moment_tensor; it must read the product the same way.
    expect(pick(projectMomentTensor(products), DETAIL_FIELDS)).toEqual(pick(row, DETAIL_FIELDS));
  });
});

describe('projectMomentTensors — every contributed moment-tensor product', () => {
  it('returns every product in upstream order, preferred first, duplicates kept', () => {
    const products = productsOf('nc72282711.moment-tensors.detail.json');
    const rows = projectMomentTensors(products);
    expect(
      rows.map((row) => [row.source, row.solution_source, row.code, row.is_preferred]),
    ).toEqual([
      ['nc', 'NC', 'nc72282711_mt1', true],
      ['us', 'us', 'us_b000s5tp_mww', false],
      ['us', 'us', 'usb000s5tp', false],
      ['us', 'gcmt', 'us_b000s5tp_mwc_gcmt', false],
      ['us', 'us', 'us_b000s5tp_mwb', false],
      ['us', 'nc', 'us_b000s5tp_mwr_nc', false],
    ]);
    // The two Mww rows are separate contributions under two codes.
    expect(rows[2]).toEqual({
      source: 'us',
      solution_source: 'us',
      code: 'usb000s5tp',
      is_preferred: false,
      magnitude: 6.1,
      magnitude_type: 'Mww',
      derived_depth_km: 11.5,
      scalar_moment_nm: 1.73e18,
      nodal_plane_1: { strike: 157, dip: 77, rake: -169 },
      nodal_plane_2: { strike: 64, dip: 80, rake: -13 },
      review_status: 'automatic',
      version_updated: '2014-08-24T10:55:39.000Z',
    });
    // The preferred row is the tensor detail.moment_tensor takes its metadata from.
    const detail = projectMomentTensor(products);
    expect(pick(rows[0] ?? {}, DETAIL_FIELDS)).toEqual(
      pick(
        detail,
        DETAIL_FIELDS.filter((key) => !key.startsWith('nodal_plane')),
      ),
    );
  });

  it('reads moment-tensor products only, never internal tensors or focal mechanisms', () => {
    const products = productsOf('us6000u18k.detail.json');
    expect(products['internal-moment-tensor']).toHaveLength(1);
    const rows = projectMomentTensors(products);
    expect(rows.map((row) => [row.code, row.magnitude_type, row.derived_depth_km])).toEqual([
      ['us_6000u18k_mww', 'Mww', 13.5],
      ['us_6000u18k_mwc', 'Mwc', 10],
    ]);
    expect(
      projectMomentTensors({
        'focal-mechanism': productsOf('nc72282711.moment-tensors.detail.json')['focal-mechanism'],
      }),
    ).toEqual([]);
  });

  it('is empty for an event without moment-tensor products', () => {
    expect(projectMomentTensors(undefined)).toEqual([]);
    expect(projectMomentTensors({})).toEqual([]);
    expect(projectMomentTensors({ 'moment-tensor': [] })).toEqual([]);
  });
});

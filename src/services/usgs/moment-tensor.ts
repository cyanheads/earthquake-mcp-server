/**
 * @fileoverview Project `moment-tensor` products: every contributed solution for the
 * `moment_tensors` include, and the preferred tensor's metadata with an attributed
 * nodal-plane solution for `detail.moment_tensor`. Both read a tensor through one
 * per-product projection.
 * @module services/usgs/moment-tensor
 */

import { maybe, num, productUpdateTimeIso } from './product-fields.js';
import type {
  EarthquakeEventDetail,
  EventMomentTensor,
  NodalPlane,
  UsgsMomentTensorProperties,
  UsgsNodalPlaneProperties,
  UsgsProduct,
} from './types.js';

type MomentTensor = NonNullable<EarthquakeEventDetail['moment_tensor']>;
type ProductType = NonNullable<MomentTensor['nodal_planes_from']>['product'];
type Products = Record<string, UsgsProduct[] | undefined>;

function readPlane(
  properties: UsgsNodalPlaneProperties | undefined,
  plane: 1 | 2,
): NodalPlane | undefined {
  const strike = num(properties?.[`nodal-plane-${plane}-strike`]);
  const dip = num(properties?.[`nodal-plane-${plane}-dip`]);
  const rake = num(properties?.[`nodal-plane-${plane}-rake`]);
  if (strike === undefined || dip === undefined || rake === undefined) return;
  return { strike, dip, rake };
}

function readSolution(product: ProductType, entry: UsgsProduct<UsgsNodalPlaneProperties>) {
  return {
    first: readPlane(entry.properties, 1),
    second: readPlane(entry.properties, 2),
    provenance: {
      product,
      ...maybe('source', entry.source),
      ...maybe('code', entry.code),
      ...maybe('version_updated', productUpdateTimeIso(entry.updateTime)),
    },
  };
}

/** One `moment-tensor` product's own solution; a field it does not publish is left out. */
function projectTensor(
  product: UsgsProduct<UsgsMomentTensorProperties>,
): Omit<EventMomentTensor, 'is_preferred'> {
  const p = product.properties;
  return {
    ...maybe('source', product.source),
    ...maybe('solution_source', p?.['beachball-source']),
    ...maybe('code', product.code),
    ...maybe('magnitude', num(p?.['derived-magnitude'])),
    ...maybe('magnitude_type', p?.['derived-magnitude-type']),
    ...maybe('derived_depth_km', num(p?.['derived-depth'])),
    ...maybe('scalar_moment_nm', num(p?.['scalar-moment'])),
    ...maybe('percent_double_couple', num(p?.['percent-double-couple'])),
    ...maybe('nodal_plane_1', readPlane(p, 1)),
    ...maybe('nodal_plane_2', readPlane(p, 2)),
    ...maybe('review_status', p?.['review-status']),
    ...maybe('version_updated', productUpdateTimeIso(product.updateTime)),
  };
}

/** The `moment-tensor` products in upstream order, which USGS ranks preferred first. */
function tensorProducts(products: Products | undefined) {
  return (products?.['moment-tensor'] ?? []) as UsgsProduct<UsgsMomentTensorProperties>[];
}

/**
 * Every `moment-tensor` product's solution, in upstream order. `internal-moment-tensor` and
 * `focal-mechanism` products are not tensors a network contributed, so they are not read.
 */
export function projectMomentTensors(products: Products | undefined): EventMomentTensor[] {
  return tensorProducts(products).map((product, index) => ({
    is_preferred: index === 0,
    ...projectTensor(product),
  }));
}

/** Select one complete pair in product order, retaining a preferred single plane if none exists. */
export function projectMomentTensor(products: Products): MomentTensor {
  const preferred = tensorProducts(products)[0];
  const tensor = preferred && projectTensor(preferred);
  const preferredSolution = preferred && readSolution('moment-tensor', preferred);
  let solution = preferredSolution;

  if (!solution?.first || !solution.second) {
    search: for (const type of ['moment-tensor', 'focal-mechanism'] as const) {
      const entries = products[type];
      if (!entries) continue;
      for (let index = type === 'moment-tensor' ? 1 : 0; index < entries.length; index++) {
        const entry = entries[index];
        if (!entry) continue;
        const candidate = readSolution(type, entry);
        if (candidate.first && candidate.second) {
          solution = candidate;
          break search;
        }
      }
    }
  }

  return {
    ...maybe('scalar_moment_nm', tensor?.scalar_moment_nm),
    ...maybe('derived_depth_km', tensor?.derived_depth_km),
    ...maybe('magnitude', tensor?.magnitude),
    ...maybe('magnitude_type', tensor?.magnitude_type),
    ...maybe('percent_double_couple', tensor?.percent_double_couple),
    ...maybe('source', tensor?.source),
    ...maybe('version_updated', tensor?.version_updated),
    ...maybe('nodal_plane_1', solution?.first),
    ...maybe('nodal_plane_2', solution?.second),
    ...maybe(
      'nodal_planes_from',
      solution?.first || solution?.second ? solution.provenance : undefined,
    ),
  };
}

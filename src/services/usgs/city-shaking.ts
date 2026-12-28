/**
 * @fileoverview PAGER's modeled city intensities, independent of the loss-estimate selector.
 * @module services/usgs/city-shaking
 */

import { z } from '@cyanheads/mcp-ts-core';
import { maybe, nonBlank, productUpdateTimeIso } from './product-fields.js';
import type { CityShaking, UsgsProduct } from './types.js';

const CitiesSchema = z.object({
  all_cities: z.array(
    z.object({
      name: z.string().min(1),
      lat: z.number(),
      lon: z.number(),
      mmi: z.number(),
      iscap: z.boolean(),
      pop: z.number().nonnegative().nullish(),
      ccode: z.string().nullish(),
    }),
  ),
});

/** Keep every city, including ties, repeated names and places without an exact population. */
export function projectCityShaking(text: string, product: UsgsProduct): CityShaking {
  const { all_cities } = CitiesSchema.parse(JSON.parse(text));
  const cities = all_cities.map((row) => ({
    name: row.name,
    latitude: row.lat,
    longitude: row.lon,
    mmi: row.mmi,
    is_capital: row.iscap,
    // A published zero does not establish that the city is uninhabited.
    ...maybe('population', row.pop || undefined),
    ...maybe('country_code', nonBlank(row.ccode)),
  }));
  cities.sort((a, b) => b.mmi - a.mmi);
  return {
    ...maybe('version_updated', productUpdateTimeIso(product.updateTime)),
    city_count: cities.length,
    cities,
  };
}

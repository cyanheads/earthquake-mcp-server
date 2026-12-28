/**
 * @fileoverview ShakeAlert summary layouts and first-message selection across product revisions.
 * @module tests/services/shake-alert.test
 */
import { expect, it } from 'vitest';
import { projectShakeAlert } from '@/services/usgs/shake-alert.js';

const initial = {
  id: 'initialAlertCollection',
  properties: { elapsed: 26.234, magnitude: 3.4, num_stations: 8 },
};
const final = {
  id: 'finalAlertCollection',
  properties: { elapsed: 42.967, magnitude: 3.7, num_stations: 18 },
};
const project = (fields: object) =>
  projectShakeAlert(
    JSON.stringify({ properties: { elapsed: 217.3, magnitude: 2.6 }, ...fields }),
    {},
  );

it.each([
  { initial_alert: initial, final_alert: final },
  { alerts: [final, initial] },
  { alerts: [initial, final], initial_alert: initial },
])('finds the first message in legacy, reordered and mixed collections (%#)', (fields) => {
  expect(project(fields)).toEqual({
    initial_alert: { seconds_after_origin: 26.234, magnitude: 3.4, num_stations: 8 },
  });
});

it('never substitutes an update or the top-level estimates for an absent first message', () => {
  const result = project({ alerts: [final], cities: { features: [] } });
  expect(result).toEqual({ cities: [] });
});

it('keeps zero values, a mixed numeric MMI column and missing station counts', () => {
  const city = { name: 'Hermosa Beach', citydist: 5.3111097980425805, warning_time: 0, mmi: 3 };
  expect(
    project({
      initial_alert: { properties: { elapsed: 0, magnitude: 3 } },
      cities: {
        features: [
          { properties: city },
          {
            properties: {
              name: 'Salem',
              citydist: 426.96492844684053,
              warning_time: 91.1497938109505,
              mmi: '1',
            },
          },
        ],
      },
    }),
  ).toEqual({
    initial_alert: { seconds_after_origin: 0, magnitude: 3 },
    cities: [
      { name: 'Hermosa Beach', distance_km: 5.3111097980425805, warning_time_s: 0, mmi: 3 },
      { name: 'Salem', distance_km: 426.96492844684053, warning_time_s: 91.1497938109505, mmi: 1 },
    ],
  });
});

it.each(['', '  ', 'invalid', false, null])('rejects malformed MMI %j', (mmi) => {
  const properties = { name: 'Salem', citydist: 1, warning_time: 0, mmi };
  expect(() => project({ cities: { features: [{ properties }] } })).toThrow();
});

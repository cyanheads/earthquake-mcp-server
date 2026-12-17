/**
 * @fileoverview Tests for the shared query-param builder and its 30-day start-time default.
 * @module tests/tools/query-params.test
 */

import { describe, expect, it, vi } from 'vitest';
import {
  FDSN_TIMESTAMP_PATTERN,
  normalizeFdsnTimestamp,
  resolveDateBounds,
} from '@/mcp-server/tools/fdsn-dates.js';
import {
  buildQueryParams as build,
  invertedRange as checkRange,
  type EarthquakeFilterInput,
  earthquakeFilterFields,
  filterQueryEcho,
  ignoredUsgsFilters,
  queryEchoFields,
} from '@/mcp-server/tools/query-params.js';

const DAY_MS = 86_400_000;

function validDates(input: EarthquakeFilterInput, source: 'usgs' | 'emsc') {
  const dates = resolveDateBounds(input, source);
  if (dates.invalidDate !== undefined) throw new Error(dates.invalidDate);
  return dates;
}

function buildQueryParams(input: EarthquakeFilterInput, source: 'usgs' | 'emsc' = 'usgs') {
  return build(input, validDates(input, source));
}

function invertedRange(input: EarthquakeFilterInput) {
  return checkRange(input, validDates(input, 'usgs'));
}

describe('invertedRange', () => {
  it('keeps magnitude and product vocabularies open and normalizes optional blank filters', () => {
    expect(earthquakeFilterFields.magnitude_type.parse(' future-mag ')).toBe('future-mag');
    expect(earthquakeFilterFields.product_type.parse(' future-product ')).toBe('future-product');
    expect(earthquakeFilterFields.review_status.parse('  ')).toBe('');
    expect(earthquakeFilterFields.review_status.parse(' reviewed ')).toBe('reviewed');
    expect(earthquakeFilterFields.review_status.safeParse('deleted').success).toBe(false);
  });
  it('compares instants past millisecond precision without narrowing accepted grammar', () => {
    expect(
      invertedRange({
        start_time: '2025-01-01T00:00:00.0009Z',
        end_time: '2025-01-01T00:00:00.0008Z',
      }),
    ).toContain('start_time');
    expect(
      invertedRange({
        start_time: '2025-01-01T01:00:00.00090+01:00',
        end_time: '2025-01-01T00:00:00.0009Z',
      }),
    ).toBeUndefined();
    expect(
      invertedRange({ start_time: '2025-1-1 00:00', end_time: '2025-01-01T00:00:00Z' }),
    ).toBeUndefined();
  });
  it('compares a supported rollover and identifies invalid dates separately', () => {
    const end_time = '2025-01-01';
    expect(resolveDateBounds({ start_time: '2025-13-45', end_time }, 'usgs').invalidDate).toContain(
      'start_time',
    );
    expect(invertedRange({ start_time: '2025-02-30', end_time })).toBe(
      'start_time (2025-02-30) is after end_time (2025-01-01).',
    );
    expect(
      invertedRange({
        start_time: '2024-02-29T24:01:00.00090+01:00',
        end_time: '2024-02-29T23:01:00.0009Z',
      }),
    ).toBeUndefined();
    expect(
      invertedRange({
        start_time: '2024-02-29T24:01:00.00091+01:00',
        end_time: '2024-02-29T23:01:00.0009Z',
      }),
    ).toBeDefined();
  });
});

describe('defaultStartTime', () => {
  it('anchors offsetless FDSN midnight in UTC for date-only and explicit forms', () => {
    const expected = '2026-09-10T00:00:00.000Z';
    expect(buildQueryParams({ end_time: '2026-10-10' }).startTime).toBe(expected);
    expect(buildQueryParams({ end_time: '2026-10-10T00:00:00' }).startTime).toBe(expected);
    expect(buildQueryParams({ end_time: '2026-10-10T02:00:00+02:00' }).startTime).toBe(expected);
  });

  it('resolves to exactly 30 days before an explicit end_time', () => {
    expect(buildQueryParams({ end_time: '2026-06-30' }).startTime).toBe(
      new Date(new Date('2026-06-30').getTime() - 30 * DAY_MS).toISOString(),
    );
  });

  it('uses the current instant for the 30-day window even with a revision cutoff', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-06-30T05:04:03.123Z'));
      for (const input of [{}, { updated_after: '2020' }]) {
        expect(validDates(input, 'usgs')).toMatchObject({
          startTime: '2026-05-31T05:04:03.000Z',
          changes: [],
        });
        expect(validDates(input, 'emsc')).toMatchObject({
          startTime: '2026-05-31T05:04:03.123Z',
          changes: [],
        });
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses an unparseable end_time instead of dropping the default', () => {
    expect(resolveDateBounds({ end_time: 'not-a-date' }, 'usgs').invalidDate).toContain(
      'not-a-date',
    );
  });

  it.each([
    ['2026-01-01T00:00:00+24:00', '2025-12-01T00:00:00.000Z'],
    ['2026-01-01T00:00:00+24:01', '2025-11-30T23:59:00.000Z'],
    ['9999-12-31T24:30', '9999-12-02T00:30:00.000Z'],
    ['2026-12-31T23:59:60Z', '2026-12-02T00:00:00.000Z'],
    ['2026-02-30T24:30:60', '2026-02-01T00:31:00.000Z'],
  ])('derives the 30-day start for %s', (end_time, expected) => {
    for (const source of ['usgs', 'emsc'] as const)
      expect(buildQueryParams({ end_time }, source).startTime).toBe(expected);
  });
});

describe('buildQueryParams', () => {
  it.each([
    ['1900-02-29', '1900-03-01T00:00:00'],
    ['2000-02-29', '2000-02-29T00:00:00'],
    ['2024-02-30', '2024-03-01T00:00:00'],
    ['2026-02-31T24:30', '2026-03-04T00:30'],
    ['2026-12-31 24:00:00.0000001Z', '2027-01-01 00:00:00.0000001Z'],
    ['0099-12-31T24:30', '0100-01-01T00:30'],
  ])('uses the effective calendar date for %s', (bound, expected) => {
    expect(buildQueryParams({ start_time: bound, end_time: bound }, 'emsc')).toMatchObject({
      startTime: expected,
      endTime: expected,
    });
  });

  it('anchors the default start to the rolled end instant', () => {
    expect(buildQueryParams({ end_time: '2026-03-01T24:30+02:30' })).toMatchObject({
      startTime: '2026-01-30T22:00:00.000Z',
      endTime: '2026-03-02T00:30+02:30',
    });
  });

  it.each(['2026-03-31T22:39:43.347522Z', '2026-03-31T24:39:43.347522+02:00'])(
    'preserves sub-millisecond precision in the 30-day default for %s',
    (end_time) => {
      expect(buildQueryParams({ end_time }, 'emsc').startTime).toBe('2026-03-01T22:39:43.347522Z');
      expect(buildQueryParams({ end_time }, 'usgs').startTime).toBe('2026-03-01T22:39:43.000Z');
    },
  );

  it.each([
    '2026-00-31T24:30',
    '2026-13-31T24:30',
    '2026-02-00T24:30',
    '2026-02-32T24:30',
    '2026-02-30T25:30',
    '2026-02-30T24:60',
    '2026-02-30T24:30:61',
  ])('rejects unsupported components in %s before rollover', (bound) => {
    expect(resolveDateBounds({ start_time: bound }, 'usgs').invalidDate).toContain(bound);
  });

  it.each(['2026-02-30T24:30:00+25:00', '2026-02-30T24:30:00+01:60', '9999-12-31T24:30'])(
    'keeps the existing upstream path for %s',
    (bound) => {
      expect(buildQueryParams({ start_time: bound, end_time: bound })).toMatchObject({
        startTime: bound,
        endTime: bound,
      });
      expect(invertedRange({ start_time: bound, end_time: '2025-01-01' })).toBeUndefined();
    },
  );

  it('applies the 30-day default when start_time is omitted (issue #12)', () => {
    const params = buildQueryParams({ end_time: '2026-06-30', min_magnitude: 5 });
    expect(params.startTime).toBe(
      new Date(new Date('2026-06-30').getTime() - 30 * DAY_MS).toISOString(),
    );
    expect(params.endTime).toBe('2026-06-30T00:00:00');
    expect(params.minMagnitude).toBe(5);
  });

  it.each([
    ['2026-02-30T24:30:00+24:00', '2026-03-03T00:30:00+24:00'],
    ['2026-11-31T03:07:60+2400', '2026-12-01T03:08:00+2400'],
    ['2026-11-31T03:07:60-24:59', '2026-12-01T03:08:00-24:59'],
  ])('rolls %s without rewriting the offset', (start_time, expected) => {
    expect(buildQueryParams({ start_time }).startTime).toBe(expected);
    expect(invertedRange({ start_time, end_time: expected })).toBeUndefined();
    expect(invertedRange({ start_time, end_time: '2025' })).toContain('start_time');
  });

  it('resolves an explicit date-only start_time to midnight', () => {
    const params = buildQueryParams({ start_time: '2026-05-31', end_time: '2026-06-30' });
    expect(params.startTime).toBe('2026-05-31T00:00:00');
  });

  it('maps all filter fields to their FDSN param names', () => {
    const params = buildQueryParams({
      start_time: '2026-01-01',
      end_time: '2026-02-01',
      min_magnitude: 2.5,
      max_magnitude: 8,
      latitude: 35,
      longitude: 139,
      radius_km: 100,
      min_depth_km: 0,
      max_depth_km: 70,
      alert_level: 'yellow',
      min_felt: 10,
      min_significance: 600,
      min_mmi: 7,
      min_cdi: 1,
      event_type: 'quarry blast',
    });
    expect(params).toEqual({
      startTime: '2026-01-01T00:00:00',
      endTime: '2026-02-01T00:00:00',
      minMagnitude: 2.5,
      maxMagnitude: 8,
      latitude: 35,
      longitude: 139,
      radiusKm: 100,
      minDepthKm: 0,
      maxDepthKm: 70,
      alertLevel: 'yellow',
      minFelt: 10,
      minSignificance: 600,
      minMmi: 7,
      minCdi: 1,
      eventType: 'quarry blast',
    });
  });

  it('omits absent optional filters instead of sending undefined', () => {
    const params = buildQueryParams({ start_time: '2026-01-01' });
    expect(Object.keys(params)).toEqual(['startTime']);
  });

  it('trims each event_type list member, which USGS would read as another, unlisted type', () => {
    expect(buildQueryParams({ event_type: 'earthquake, explosion' }).eventType).toBe(
      'earthquake,explosion',
    );
    expect(buildQueryParams({ event_type: 'quarry blast ,  explosion' }).eventType).toBe(
      'quarry blast,explosion',
    );
    expect(
      filterQueryEcho(buildQueryParams({ event_type: 'earthquake , explosion' }), 'usgs'),
    ).toEqual({ event_type: 'earthquake,explosion', start_time: expect.any(String) });
  });
});

describe('ignoredUsgsFilters', () => {
  it('names event_type among the USGS-only filters an EMSC query drops (issue #24)', () => {
    // EMSC's FDSN endpoint has no eventtype parameter and answers one with HTTP 400,
    // so the filter has to be reported as ignored rather than forwarded.
    expect(ignoredUsgsFilters({ event_type: 'earthquake' }, 'emsc')).toEqual(['event_type']);
  });

  it('reports event_type alongside the other USGS-only filters', () => {
    expect(
      ignoredUsgsFilters(
        { alert_level: 'red', event_type: 'earthquake', min_felt: 5, min_significance: 600 },
        'emsc',
      ),
    ).toEqual(['alert_level', 'event_type', 'min_felt', 'min_significance']);
  });

  it('names min_mmi and min_cdi in alphabetical place for an EMSC query (issue #65)', () => {
    expect(
      ignoredUsgsFilters(
        { min_mmi: 7, min_cdi: 6, min_felt: 5, product_type: 'shakemap', event_type: 'earthquake' },
        'emsc',
      ),
    ).toEqual(['event_type', 'min_cdi', 'min_felt', 'min_mmi', 'product_type']);
    expect(ignoredUsgsFilters({ min_mmi: 7, min_cdi: 6 }, 'usgs')).toEqual([]);
  });

  it('reports nothing for a USGS query, where every filter is sent', () => {
    expect(ignoredUsgsFilters({ event_type: 'earthquake', alert_level: 'red' }, 'usgs')).toEqual(
      [],
    );
  });

  it('reports nothing when no USGS-only filter was supplied', () => {
    expect(ignoredUsgsFilters({ min_magnitude: 5 }, 'emsc')).toEqual([]);
  });
});

describe('min_mmi — the ShakeMap intensity on land (issue #110)', () => {
  it('describes the filter as matching the strongest shaking modeled on land', () => {
    const description = earthquakeFilterFields.min_mmi.description ?? '';
    expect(description).toMatch(/strongest shaking USGS modeled on land/);
    expect(description).toMatch(/offshore .*can be stronger/);
    expect(description).toMatch(/whose ShakeMap has no intensity on land, never matches/);
  });

  it('describes the echoed filter as the land value', () => {
    expect(queryEchoFields.min_mmi.description).toMatch(/\bon land\b/);
  });
});

describe('normalizeFdsnTimestamp (issue #29)', () => {
  it.each([
    '2026-05-23T04:05',
    '2026-05-23 04:05:06.123456-0700',
    '2026-05-23T04:05:06.123456+02:30',
  ])('preserves the explicit timestamp bytes for %s', (value) => {
    expect(normalizeFdsnTimestamp(value)).toBe(value);
    expect(buildQueryParams({ start_time: value, end_time: value }, 'emsc')).toMatchObject({
      startTime: value,
      endTime: value,
    });
  });

  it.each([
    ['2020', '2020-01-01T00:00:00'],
    ['2020-3', '2020-03-01T00:00:00'],
    ['2020-3-5', '2020-03-05T00:00:00'],
    ['2020-03-05', '2020-03-05T00:00:00'],
    ['2020-03-5', '2020-03-05T00:00:00'],
    ['2020-3-05', '2020-03-05T00:00:00'],
  ])('expands and zero-pads %s to %s', (input, expected) => {
    expect(normalizeFdsnTimestamp(input)).toBe(expected);
  });

  it.each([
    '2020-03-05T00:00:00',
    '2026-05-23T00:00:00',
    '2020-03-05T00:00:00.000Z',
    '2026-05-23T00:00:00+02:00',
  ])('leaves the already-canonical %s untouched', (input) => {
    expect(normalizeFdsnTimestamp(input)).toBe(input);
  });

  it('preserves the time part while padding the date part', () => {
    expect(normalizeFdsnTimestamp('2020-3-5T04:05:06.700Z')).toBe('2020-03-05T04:05:06.700Z');
    expect(normalizeFdsnTimestamp('2020 04:05')).toBe('2020-01-01 04:05');
  });

  it('leaves a calendar-invalid but digit-shaped value for the upstream to reject', () => {
    // Local validation is shape-only on purpose — USGS names the offending parameter
    // far better than a local calendar check could.
    expect(normalizeFdsnTimestamp('2026-13-45')).toBe('2026-13-45T00:00:00');
  });

  it('returns an unrecognized value unchanged rather than inventing a date', () => {
    for (const value of ['last tuesday', '03/05/2020', '', '[object Object]T00:00:00']) {
      expect(normalizeFdsnTimestamp(value)).toBe(value);
    }
  });
});

describe('FDSN_TIMESTAMP_PATTERN (issue #29)', () => {
  it.each([
    '2020-03-05',
    '2020-3-5',
    '2026-05-23T00:00:00',
    '2020-03-05T00:00:00.000Z',
    '2020-03-05 00:00',
    '2020',
    '2026-13-45',
  ])('admits %s — recoverable or upstream-decidable', (value) => {
    expect(FDSN_TIMESTAMP_PATTERN.test(value)).toBe(true);
  });

  it.each([
    '',
    '   ',
    '03/05/2020',
    'NaN-NaN-NaNT00:00:00.000Z',
    'last tuesday',
    '[object Object]T00:00:00',
  ])('rejects %s — ambiguous or no recoverable intent', (value) => {
    expect(FDSN_TIMESTAMP_PATTERN.test(value)).toBe(false);
  });

  it('admits what defaultStartTime emits, so the server default is never self-rejected', () => {
    // Acceptance criterion: defaultStartTime()'s .toISOString() output must survive
    // whatever validator lands on the input field.
    expect(FDSN_TIMESTAMP_PATTERN.test(validDates({}, 'usgs').startTime)).toBe(true);
    expect(
      FDSN_TIMESTAMP_PATTERN.test(validDates({ end_time: '2026-06-30' }, 'emsc').startTime),
    ).toBe(true);
  });
});

describe('buildQueryParams — timestamp normalization (issue #29)', () => {
  it('normalizes an explicit start_time before it reaches either adapter', () => {
    expect(buildQueryParams({ start_time: '2020-3-5' }).startTime).toBe('2020-03-05T00:00:00');
    expect(buildQueryParams({ start_time: '2020' }).startTime).toBe('2020-01-01T00:00:00');
  });

  it('normalizes end_time on the same rule', () => {
    const params = buildQueryParams({ start_time: '2020-01-01', end_time: '2020-3-5' });
    expect(params.endTime).toBe('2020-03-05T00:00:00');
  });

  it('anchors the 30-day default to the normalized end_time, not the raw one', () => {
    const params = buildQueryParams({ end_time: '2020' });
    expect(params.endTime).toBe('2020-01-01T00:00:00');
    expect(params.startTime).toBe(
      new Date(new Date('2020-01-01').getTime() - 30 * DAY_MS).toISOString(),
    );
  });

  it('leaves the server-resolved default in its own ISO form', () => {
    const params = buildQueryParams({ end_time: '2026-06-30' });
    expect(params.startTime).toBe('2026-05-31T00:00:00.000Z');
  });

  it('identifies a calendar-invalid date without silently normalizing its components', () => {
    expect(resolveDateBounds({ start_time: '2026-13-45' }, 'usgs').invalidDate).toContain(
      '2026-13-45',
    );
  });
});

describe('buildQueryParams — bounding box (issue #37)', () => {
  it('maps all four box fields to their camelCase FDSN param names', () => {
    const params = buildQueryParams({
      start_time: '2026-01-01',
      min_latitude: 32.5,
      max_latitude: 42,
      min_longitude: -125,
      max_longitude: -114,
    });
    expect(params).toMatchObject({
      minLatitude: 32.5,
      maxLatitude: 42,
      minLongitude: -125,
      maxLongitude: -114,
    });
  });

  it('forwards a literal 0 edge — a truthy guard would drop the equator', () => {
    const params = buildQueryParams({
      start_time: '2026-01-01',
      min_latitude: 0,
      min_longitude: 0,
      max_longitude: 0,
    });
    expect(params.minLatitude).toBe(0);
    expect(params.minLongitude).toBe(0);
    expect(params.maxLongitude).toBe(0);
  });

  it('accepts any single edge on its own', () => {
    expect(Object.keys(buildQueryParams({ start_time: '2026-01-01', max_latitude: 60 }))).toEqual([
      'startTime',
      'maxLatitude',
    ]);
  });

  it('carries the box alongside the circle group rather than replacing it', () => {
    const params = buildQueryParams({
      start_time: '2026-01-01',
      latitude: 35,
      longitude: -120,
      radius_km: 500,
      min_latitude: 30,
      max_latitude: 40,
    });
    expect(params.radiusKm).toBe(500);
    expect(params.minLatitude).toBe(30);
    expect(params.maxLatitude).toBe(40);
  });

  it('omits every box field when none was supplied', () => {
    const params = buildQueryParams({ start_time: '2026-01-01' });
    for (const key of ['minLatitude', 'maxLatitude', 'minLongitude', 'maxLongitude'] as const) {
      expect(params).not.toHaveProperty(key);
    }
  });
});

describe('ignoredUsgsFilters — bounding box is supported by both providers (issue #37)', () => {
  it('never names a box field as dropped for EMSC', () => {
    expect(
      ignoredUsgsFilters(
        { min_latitude: 0, max_latitude: 40, min_longitude: 0, max_longitude: 20 },
        'emsc',
      ),
    ).toEqual([]);
  });
});

describe('earthquakeFilterFields — shared validator bounds (issue #32)', () => {
  it.each([
    ['radius_km', 20001.6, 20001.7],
    ['min_depth_km', 1000, 1000.1],
    ['max_depth_km', 1000, 1000.1],
    ['min_latitude', 90, 90.1],
    ['max_latitude', 90, 90.1],
    ['min_longitude', 360, 360.1],
    ['max_longitude', 360, 360.1],
  ])('%s accepts %s and rejects %s', (field, accepted, rejected) => {
    const schema = earthquakeFilterFields[field as keyof typeof earthquakeFilterFields];
    expect(schema.safeParse(accepted).success).toBe(true);
    expect(schema.safeParse(rejected).success).toBe(false);
  });

  it.each([
    ['min_depth_km', -100, -100.1],
    ['max_depth_km', -100, -100.1],
    ['min_latitude', -90, -90.1],
    ['max_latitude', -90, -90.1],
    ['min_longitude', -360, -360.1],
    ['max_longitude', -360, -360.1],
  ])('%s accepts the lower bound %s and rejects %s', (field, accepted, rejected) => {
    const schema = earthquakeFilterFields[field as keyof typeof earthquakeFilterFields];
    expect(schema.safeParse(accepted).success).toBe(true);
    expect(schema.safeParse(rejected).success).toBe(false);
  });

  it('rejects a blank or whitespace-only event_type and trims a real one', () => {
    expect(earthquakeFilterFields.event_type.safeParse('').success).toBe(false);
    expect(earthquakeFilterFields.event_type.safeParse('   ').success).toBe(false);
    expect(earthquakeFilterFields.event_type.parse('  quarry blast  ')).toBe('quarry blast');
  });
});

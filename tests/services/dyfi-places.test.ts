/**
 * @fileoverview Unit and linear-time scaling tests for the DYFI `cdi_zip.txt` CSV parser
 * and `projectDyfiPlaces` projection (issue #84).
 * @module tests/services/dyfi-places.test
 */

import { describe, expect, it } from 'vitest';
import { projectDyfiPlaces } from '@/services/usgs/dyfi-places.js';
import { fixture } from '../helpers/usgs-fetch-stub.js';

describe('projectDyfiPlaces — format and projection (issue #84)', () => {
  it('parses mixed international and US/PR ZIP rows from us6000u18k and preserves CDI order', () => {
    const result = projectDyfiPlaces(fixture('us6000u18k.cdi_zip.txt'));
    expect(result.place_count).toBe(7);
    expect(result.response_count).toBe(17);
    expect(result.places).toEqual([
      {
        place: 'Macaracas, Los Santos, Panama',
        cdi: 7.9,
        responses: 1,
        distance_km: 29,
        latitude: 7.73,
        longitude: -80.54,
        std_dev: 0.33,
      },
      {
        place: 'Atencingo, Puebla, Mexico',
        cdi: 7.9,
        responses: 1,
        distance_km: 2280,
        latitude: 18.52,
        longitude: -98.6,
        std_dev: 0.33,
      },
      {
        place: 'Cerro Sombrero, Ngöbe Buglé, Panama',
        cdi: 7.6,
        responses: 4,
        distance_km: 107,
        latitude: 8.05,
        longitude: -81.62,
        std_dev: 0.302,
      },
      {
        place: 'Las Minas, Herrera, Panama',
        cdi: 7.5,
        responses: 7,
        distance_km: 23,
        latitude: 7.8,
        longitude: -80.74,
        std_dev: 0.277,
      },
      {
        place: 'Port Isabel, TX 78578',
        cdi: 6.1,
        responses: 1,
        distance_km: 2695,
        latitude: 26.0237,
        longitude: -97.3056,
        std_dev: 0.33,
      },
      {
        place: 'San Juan, PR 00926',
        cdi: 4.7,
        responses: 2,
        distance_km: 1988,
        latitude: 18.3469,
        longitude: -66.06,
        std_dev: 0.32,
      },
      {
        place: 'Dorado, PR 00646',
        cdi: 4.1,
        responses: 1,
        distance_km: 1975,
        latitude: 18.4364,
        longitude: -66.2783,
        std_dev: 0.33,
      },
    ]);
    for (const row of result.places) expect(row).not.toHaveProperty('suspect');
  });

  it('formats 10-column US ZIP rows from ci41584968 as "<City>, <State> <ZIP>"', () => {
    const result = projectDyfiPlaces(fixture('ci41584968.cdi_zip.txt'));
    expect(result.place_count).toBe(8);
    expect(result.places[0]).toEqual({
      place: 'Pine Valley, CA 91962',
      cdi: 2.7,
      responses: 1,
      distance_km: 24,
      latitude: 32.8116,
      longitude: -116.4538,
      std_dev: 0.33,
    });
    expect(result.places.at(-1)?.place).toBe('Anaheim, CA 92802');
  });

  it('handles quoted commas, escaped quotes, CRLF, comments, blanks, and stable CDI sort', () => {
    const csv = [
      '# Columns: ZIP/Location,CDI,No. of responses,Hypocentral distance,Latitude,Longitude,Suspect?,Standard deviation,City,State[,cityid]',
      '',
      '  # indented comment',
      '"Low::Region::Country",3.0,1,50,10.0,-80.0,0,0.30,"Low","",id1',
      '"San ""El"", Sur::Región, Norte::Country",5.5,2,10,10.5,-80.5,1,,"San ""El"", Sur","",id2',
      '"00926",5.5,3,20,18.3,-66.0,0,NaN,"San Juan, Old","PR"',
      '"93555",4.2,4,15,35.6,-117.4,2,Infinity,"","CA"',
      '"93556",4.1,1,16,35.6,-117.4,0,0.1,"Ridgecrest",""',
      '"93557",4.0,1,17,35.6,-117.4,0,0.1,"",""',
      '"Alpha:: ::Beta",3.5,1,18,1.0,2.0,0,0.2,"Alpha","",id3',
      '',
    ].join('\r\n');

    const result = projectDyfiPlaces(csv);
    expect(result.place_count).toBe(7);
    expect(result.places.map((p) => [p.place, p.cdi, p.suspect, p.std_dev])).toEqual([
      ['San "El", Sur, Región, Norte, Country', 5.5, true, undefined],
      ['San Juan, Old, PR 00926', 5.5, undefined, undefined],
      ['CA 93555', 4.2, true, undefined],
      ['Ridgecrest, 93556', 4.1, undefined, 0.1],
      ['93557', 4.0, undefined, 0.1],
      ['Alpha, Beta', 3.5, undefined, 0.2],
      ['Low, Region, Country', 3.0, undefined, 0.3],
    ]);
    expect(result.places[0]).not.toHaveProperty('std_dev');
    expect(result.places[1]).not.toHaveProperty('std_dev');
    expect(result.places[1]).not.toHaveProperty('suspect');
    expect(result.places[2]).not.toHaveProperty('std_dev');
    expect(result.places[2]?.suspect).toBe(true);
  });

  it('returns an empty list for a header-only file', () => {
    const headerOnly =
      '# Columns: ZIP/Location,CDI,No. of responses,Hypocentral distance,Latitude,Longitude,Suspect?,Standard deviation,City,State[,cityid]\n\n';
    expect(projectDyfiPlaces(headerOnly)).toEqual({
      place_count: 0,
      response_count: 0,
      places: [],
    });
  });

  it.each([
    ['unclosed quote', '"Macaracas::Los Santos::Panama,7.9,1,29,7.73,-80.54,0,0.33,"Macaracas",""'],
    ['too few columns', '"93555",7.1,314,17,35.69,-117.44,0,0.09,"Ridgecrest"'],
    ['invalid CDI', '"93555",abc,314,17,35.69,-117.44,0,0.09,"Ridgecrest","CA"'],
    ['invalid responses', '"93555",7.1,-1,17,35.69,-117.44,0,0.09,"Ridgecrest","CA"'],
    ['fractional responses', '"93555",7.1,1.5,17,35.69,-117.44,0,0.09,"Ridgecrest","CA"'],
    ['invalid distance', '"93555",7.1,3,NaN,35.69,-117.44,0,0.09,"Ridgecrest","CA"'],
    ['invalid latitude', '"93555",7.1,3,17,, -117.44,0,0.09,"Ridgecrest","CA"'],
    ['invalid longitude', '"93555",7.1,3,17,35.69,Infinity,0,0.09,"Ridgecrest","CA"'],
    ['negative suspect', '"93555",7.1,3,17,35.69,-117.44,-1,0.09,"Ridgecrest","CA"'],
    ['non-integer suspect', '"93555",7.1,3,17,35.69,-117.44,0.5,0.09,"Ridgecrest","CA"'],
    ['non-numeric suspect', '"93555",7.1,3,17,35.69,-117.44,yes,0.09,"Ridgecrest","CA"'],
    ['blank place label', '"",7.1,3,17,35.69,-117.44,0,0.09,"",""'],
    [
      'trailing chars after closing quote',
      '"93555"junk,7.1,3,17,35.69,-117.44,0,0.09,"Ridgecrest","CA"',
    ],
  ])('rejects %s', (_label, body) => {
    expect(() => projectDyfiPlaces(body)).toThrow();
  });
});

describe('projectDyfiPlaces — linear-time CSV parsing cost (timing)', () => {
  const sizes = [5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 320_000];
  const shapes: [string, (size: number) => string][] = [
    [
      'one long quoted line ending in LF',
      (size) =>
        `# Columns: h\n"${'a,b""c'.repeat(Math.floor(size / 6))}::Reg::Ctry",5.0,1,10,1.0,2.0,0,0.1,"x","",id\n`,
    ],
    [
      'repeated CRLF rows',
      (size) => {
        const row = '"93555",7.1,10,17,35.69,-117.44,0,0.09,"Ridgecrest","CA"\r\n';
        return `# Columns: h\r\n${row.repeat(Math.max(1, Math.floor(size / row.length)))}`;
      },
    ],
    [
      'long comment line followed by one row',
      (size) => `# ${'x'.repeat(size)}\n"93555",7.1,10,17,35.69,-117.44,0,0.09,"Ridgecrest","CA"\n`,
    ],
  ];

  const cpuMicros = (input: string, batch: number) => {
    let least = Number.POSITIVE_INFINITY;
    for (let run = 0; run < 5; run++) {
      const before = process.threadCpuUsage();
      for (let call = 0; call < batch; call++) {
        projectDyfiPlaces(input);
      }
      const spent = process.threadCpuUsage(before);
      least = Math.min(least, (spent.user + spent.system) / batch);
    }
    return least;
  };

  it.each(shapes)('stays linear on %s', { timeout: 0 }, (_label, make) => {
    const times: number[] = [];
    for (const size of sizes) {
      const input = make(size);
      times.push(cpuMicros(input, Math.max(1, Math.floor(80_000 / size))));
      expect(times.at(-1)).toBeLessThan(2_000_000);
    }
    const ratio = (times.at(-1) ?? 0) / Math.max(times[0] ?? 1, 1);
    expect(ratio).toBeLessThan(256);
  });
});

/**
 * @fileoverview Tests for the USGS text projections — the HTML-to-text conversion, the
 * inline-content read, and the per-product metadata — against live captures and the markup
 * shapes USGS publishes, plus the conversion's cost on adversarial markup.
 * @module tests/services/text-products.test
 */

import { describe, expect, it } from 'vitest';
import { formatEventDetail } from '@/mcp-server/tools/schemas.js';
import { htmlToText, projectObservedImpact, projectTexts } from '@/services/usgs/text-products.js';
import type { UsgsProduct } from '@/services/usgs/types.js';
import { fixture } from '../helpers/usgs-fetch-stub.js';

/** References as published: no content files to resolve against. */
const asPublished = (reference: string) => reference.trim() || undefined;

const html = (markup: string) => htmlToText(markup, asPublished);

/** One product carrying `bytes` inline, the way USGS publishes text products. */
const inline = (
  bytes: string,
  contentType = '1',
  extra: Partial<UsgsProduct> = {},
): UsgsProduct => ({ contents: { '': { bytes, contentType } }, ...extra });

/** One product type from a detail capture, named by its fixture prefix. */
const products = (capture: string, type: string): UsgsProduct[] =>
  JSON.parse(fixture(`${capture}.detail.json`)).properties.products[type];

/** The us6000t7zp capture trimmed to its origin and text products. */
const T7ZP = 'us6000t7zp.text-products';

describe('htmlToText — structure', () => {
  it('keeps headings, paragraphs, list items, and link URLs from a live capture', () => {
    const [summary] = projectTexts(products(T7ZP, 'general-text'));
    expect(summary?.text.split('\n\n').slice(0, 2)).toEqual([
      'Key Points (updated August 7, 2026, 20:24 UTC)',
      [
        '- A magnitude 7.5 earthquake occurred in northern Venezuela, west of Caracas. This earthquake is the mainshock in a double event, following a magnitude 7.2 earthquake by 32 seconds.',
        '- The USGS assesses (https://earthquake.usgs.gov/earthquakes/eventpage/us6000t7zp/pager) that high casualties and damage are probable, and that the disaster is likely widespread.',
        '- Aftershocks (https://earthquake.usgs.gov/earthquakes/eventpage/us6000t7zp/oaf/overview), some potentially with strong shaking, may follow this earthquake.',
        '- If you experienced this earthquake, please tell us about it with the Did You Feel It? (https://earthquake.usgs.gov/earthquakes/eventpage/us6000t7zp/tellus) survey.',
      ].join('\n'),
    ]);
  });

  it.each([
    ['paragraphs', '<p>One</p><p>Two</p>', 'One\n\nTwo'],
    ['headings', '<h2>Title</h2>Body<h4>Sub</h4>More', 'Title\n\nBody\n\nSub\n\nMore'],
    ['line breaks, capped at a blank line', 'a<br>b<br/><br><br>c</br>d', 'a\nb\n\nc\nd'],
    ['whitespace collapsed as a browser does', '<p>\n  a \r\n\t b&nbsp; c  </p>', 'a b c'],
    [
      'inline elements',
      'The <b>Shake</b>Alert<sup>&reg;</sup> <i>system</i>',
      'The ShakeAlert® system',
    ],
    ['an unordered list', 'Intro<ul><li>a</li><li>b</li></ul>End', 'Intro\n\n- a\n- b\n\nEnd'],
    ['an ordered list', '<ol><li>a<li>b</ol>', '1. a\n2. b'],
    ['a nested list', '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>', '- a\n- b\n- c'],
    [
      'an ordered list inside an unordered one',
      '<ul><li>a<ol><li>b</ol><li>c</ul>',
      '- a\n1. b\n- c',
    ],
    ['a list item with paragraphs', '<ul><li><p>a</p></li><li><p>b</p></li></ul>', '- a\n\n- b'],
    [
      'an empty item leaving no marker behind',
      '<ul><li></li></ul>after<ul><li></ul>x',
      'after\n\nx',
    ],
    [
      'table cells and rows',
      '<table><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></table>',
      'a b\nc',
    ],
    [
      'figure and caption',
      '<figure><figcaption>Map.</figcaption></figure><p>Text</p>',
      'Map.\n\nText',
    ],
    ['nothing but markup', '<p> </p><ul><li></li></ul><!-- note -->', ''],
  ])('converts %s', (_label, markup, expected) => {
    expect(html(markup)).toBe(expected);
  });
});

describe('htmlToText — tolerance (issue #109 acceptance)', () => {
  it('keeps comment lookalikes and hidden markup out of the converted text', () => {
    expect(html('a<!--[CDATA[hidden]]-->b<!--[CDATA[unfinished')).toBe('ab');
    expect(
      html(
        '<title><![CDATA[x]]></title><style><![CDATA[y]]></style><script><![CDATA[z]]></script>ok',
      ),
    ).toBe('ok');
    expect(projectTexts([inline('<![CDATA[x]]>', 'text/plain')])).toEqual([
      { text: '<![CDATA[x]]>' },
    ]);
  });

  it.each([
    ['a<![CDATA[<b>x</b>]]>b', 'a<b>x</b>b'],
    ['a<![CDATA[<b>x</b>', 'a<b>x</b>'],
    ['<![CDATA[x]]', 'x]]'],
    ['<![CDATA[x]]]> &amp; <![CDATA[&amp;]]>', 'x] & &amp;'],
    ['<![CDATA[]]>a<![CDATA[', 'a'],
    ['<ol><li><![CDATA[ a  b ]]><li><sup><![CDATA[2]]></sup></ol>', '1. a b\n2. ^2'],
    ['<a href="ref"><![CDATA[one]]><![CDATA[two]]></a>', 'onetwo (ref)'],
  ])('keeps CDATA literal in %s', (markup, expected) => {
    expect(html(markup)).toBe(expected);
  });

  it('reads an unquoted attribute split across lines, as us6000tgb9 publishes it', () => {
    expect(
      html(
        '<li><a\nhref=https://earthquake.usgs.gov/earthquakes/eventpage/us6000tgb9/ground-failure/summary>Landslides</a> are likely.</li>',
      ),
    ).toBe(
      '- Landslides (https://earthquake.usgs.gov/earthquakes/eventpage/us6000tgb9/ground-failure/summary) are likely.',
    );
  });

  it('breaks paragraphs at unclosed <p>, as us6000qw60 publishes them', () => {
    expect(
      html(
        '<h2>Tectonic Summary</h2>  \nThe July 29 event.\n<p>\n \n\nWhile commonly\n<p>\n \n\nThe 29 July',
      ),
    ).toBe('Tectonic Summary\n\nThe July 29 event.\n\nWhile commonly\n\nThe 29 July');
  });

  it('keeps a bare ampersand and decodes entities', () => {
    expect(html('Duputel, Z., Rivera, L., & Hayes &amp; co &lt;b&gt; &#8212; &#x2014; AT&T')).toBe(
      'Duputel, Z., Rivera, L., & Hayes & co <b> — — AT&T',
    );
  });

  it('drops script and style text, closed or not', () => {
    expect(html('<p>Before<script>alert("x <b>y</b>")</script> after</p>')).toBe('Before after');
    expect(html('<style>p { color: red }</style><p>Shown</p><STYLE/>a{}</style>z')).toBe(
      'Shown\n\nz',
    );
    expect(html('<p>Kept</p><script>never shown')).toBe('Kept');
  });

  it('decodes an attribute entity only where HTML does', () => {
    expect(html('<a href="https://x.test/?a=1&amp;b=2&region=3">q</a>')).toBe(
      'q (https://x.test/?a=1&b=2&region=3)',
    );
  });

  it('drops a title element, which a browser never shows', () => {
    expect(html('<title>Event page</title><p>Shown</p>')).toBe('Shown');
  });

  it('marks a superscript so a footnote never reads as part of the number before it', () => {
    expect(html('about 08:19 UTC on Dec 29<sup>1</sup>].<br><sup>1</sup>Time conversion')).toBe(
      'about 08:19 UTC on Dec 29^1].\n^1Time conversion',
    );
    expect(html('The ShakeAlert<sup>&reg;</sup> system, 10<sup> 6</sup>, 5<sup></sup>x')).toBe(
      'The ShakeAlert® system, 10 ^6, 5x',
    );
  });
});

describe('htmlToText — links and images', () => {
  it.each([
    ['text and URL', '<a href="https://x.test/a">Read</a>', 'Read (https://x.test/a)'],
    ['text that is the URL', '<a href="https://x.test">https://x.test</a>', 'https://x.test'],
    ['no text', 'See <a href="https://x.test/a"></a>.', 'See https://x.test/a.'],
    ['no href', '<a name="top">Top</a>', 'Top'],
    ['a blank href', '<a href=" ">Top</a>', 'Top'],
    ['whitespace around the URL', '<a href=" https://x.test/a ">a</a>', 'a (https://x.test/a)'],
    [
      'the first of two hrefs',
      '<a href="https://x.test/1" href="https://x.test/2">a</a>',
      'a (https://x.test/1)',
    ],
    [
      'an unclosed link at the end',
      'Go <a href="https://x.test/a">there',
      'Go there (https://x.test/a)',
    ],
    [
      'a link opened inside another',
      '<a href="https://x.test/1">a<a href="https://x.test/2">b</a>',
      'a (https://x.test/1)b (https://x.test/2)',
    ],
    [
      'a URL kept beside a paragraph inside the link',
      '<a href="https://x.test/a"><p>a</p></a>b',
      'a (https://x.test/a)\n\nb',
    ],
    [
      'an image with alt text',
      '<img src="https://x.test/m.jpg" alt="Map">',
      'Map (https://x.test/m.jpg)',
    ],
    [
      'an image with blank alt text',
      '<img src="https://x.test/m.jpg" alt=" ">',
      'https://x.test/m.jpg',
    ],
    ['an image without a source', '<img alt="Map">', 'Map'],
  ])('renders %s', (_label, markup, expected) => {
    expect(html(markup)).toBe(expected);
  });

  it('resolves a reference naming a content file through that file, as us1000778i publishes it', () => {
    const [first] = projectTexts(products('us1000778i', 'general-text'));
    expect(first?.text).toBe(
      'View before and after satellite photos of Waiapapa Bay (https://earthquake.usgs.gov/product/general-text/us1000778i-1479838099163/admin/1555365336454/WaiapapaBay-Comparison-lg.jpg) showing fault scarp and uplift.',
    );
  });

  it('resolves other relative references against the content directory, and keeps them without one', () => {
    const base = 'https://earthquake.usgs.gov/product/general-text/c/admin/1/';
    const markup =
      '<a href="b.jpg">b</a> <img src="./c.png" alt="c"> <a href="/x">x</a> <a href="https://y.test/z">z</a>';
    const withFiles = inline(markup, '1', {
      contents: {
        '': { bytes: markup, contentType: '1' },
        'a.jpg': { url: `${base}a.jpg` },
      },
    });
    expect(projectTexts([withFiles])[0]?.text).toBe(
      `b (${base}b.jpg) c (${base}c.png) x (https://earthquake.usgs.gov/x) z (https://y.test/z)`,
    );
    expect(projectTexts([inline(markup)])[0]?.text).toBe(
      'b (b.jpg) c (./c.png) x (/x) z (https://y.test/z)',
    );
  });
});

describe('projectTexts and projectObservedImpact', () => {
  it('returns the us6000t7zp notice with its version and review state', () => {
    expect(projectTexts(products(T7ZP, 'general-header'))).toEqual([
      {
        text: 'The location of the mainshock was updated to include more data and refined analysis on 7/28/2026 UTC. The true location uncertainty is likely greater than the calculated 6 km (https://earthquake.usgs.gov/earthquakes/eventpage/us6000t7zp/origin/detail) because the initial arrivals are obscured by a foreshock. This earthquake was the second event in a doublet. A magnitude 7.2 foreshock (https://earthquake.usgs.gov/earthquakes/eventpage/us6000t7zc/executive) occurred 30 seconds before this magnitude 7.5 mainshock.',
        version_updated: '2026-07-28T19:02:38.148Z',
        review_status: 'Reviewed',
      },
    ]);
  });

  it('returns every product in upstream order and leaves the sender out', () => {
    const summary = projectTexts(products('us1000778i', 'general-text'));
    expect(summary.map((entry) => entry.version_updated)).toEqual([
      '2019-04-15T21:55:36.454Z',
      '2016-11-13T22:59:25.927Z',
    ]);
    expect(summary[1]?.text.startsWith('Tectonic Summary\n\nThe November 13, 2016 M 7.8')).toBe(
      true,
    );
    expect(JSON.stringify(summary)).not.toContain('senderemail');
  });

  it('keeps plain text as published, with line endings normalized and the ends trimmed', () => {
    const bytes = ' \r\nA  *b*\r\n\r\n  - c\rd\n\n\n';
    expect(projectTexts([inline(bytes, 'text/plain')])[0]?.text).toBe('A  *b*\n\n  - c\nd');
    expect(projectTexts([inline('a<b>', 'text/plain; charset=UTF-8')])[0]?.text).toBe('a<b>');
    // Any other content type is HTML, as USGS labels it "1".
    expect(projectTexts([inline('a<b>', 'text/html')])[0]?.text).toBe('a');
  });

  it('skips a product whose text is published only at a URL, or is blank', () => {
    const urlOnly: UsgsProduct = {
      contents: { '': { contentType: '1', url: 'https://x.test/t.html' } },
    };
    expect(
      projectTexts([urlOnly, { contents: {} }, {}, inline('  \n'), inline('<p></p>')]),
    ).toEqual([]);
    expect(projectTexts(undefined)).toEqual([]);
  });

  it('leaves an unpublished or blank version and review state absent', () => {
    const [entry] = projectTexts([
      inline('a', 'text/plain', { updateTime: Number.NaN, properties: { 'review-status': ' ' } }),
    ]);
    expect(entry).toEqual({ text: 'a' });
  });

  it('keeps one impact statement when another product repeats it after conversion', () => {
    expect(
      projectObservedImpact([
        inline('A & B\r\n', 'text/plain', { updateTime: 1000 }),
        inline('<p>A &amp; B</p>', '1', { updateTime: 2000 }),
      ]),
    ).toStrictEqual({ text: 'A & B', version_updated: '1970-01-01T00:00:01.000Z' });
  });

  it('retains preferred text, then each distinct converted impact statement in USGS order', () => {
    expect(projectObservedImpact(products(T7ZP, 'impact-text'))).toEqual({
      text: 'As of August 24, 2026, at least 6,500 people killed and 226,696 injured; an estimated 50,000 people missing; extensive damage to infrastructure and 59,000 buildings damaged or destroyed based on satellite imagery across 7 states, including the worst affected state of La Guaira where 80% of buildings collapsed. Damage estimated at 37 billion US dollars. Coastal uplift of 20 ft was observed at Galfa Point, Trinidad & Tobago. A tsunami was generated with maximum recorded wave heights of 4 cm on Isla de Mona and at Puerto Yabucoa and 2 cm on Isla de Vieques, Puerto Rico, U. S. Territory; 2 cm at Fort-de-France, Martinique.',
      version_updated: '2026-09-04T15:40:50.040Z',
    });
    const preferred = inline('First.', 'text/plain', {
      properties: { 'review-status': 'Reviewed' },
    });
    expect(
      projectObservedImpact([
        preferred,
        inline('Second.', 'text/plain', { updateTime: 2000 }),
        inline('<p>Second.</p>', '1', { updateTime: 3000 }),
        inline('First.', 'text/plain'),
        inline('second.', 'text/plain', { updateTime: 1000 }),
      ]),
    ).toStrictEqual({
      text: 'First.',
      other_statements: [
        { text: 'Second.', version_updated: '1970-01-01T00:00:02.000Z' },
        { text: 'second.', version_updated: '1970-01-01T00:00:01.000Z' },
      ],
    });
  });

  it('uses the first nonblank inline impact even after empty or URL-only products', () => {
    const skipped = [{ contents: { '': { url: 'https://example.org/' } } }, inline('<br>'), {}];
    expect(projectObservedImpact([...skipped, inline('Second.', 'text/plain')])).toStrictEqual({
      text: 'Second.',
    });
    expect(projectObservedImpact(skipped)).toBeUndefined();
    expect(projectObservedImpact(undefined)).toBe(undefined);
  });
});

/**
 * Thread CPU per call, in µs: calls repeat until a sample reaches about 20 ms of CPU, and the
 * least of three samples is kept, since a garbage-collection pause only ever adds time.
 */
function cpuMicros(run: () => void): number {
  let least = Number.POSITIVE_INFINITY;
  for (let sample = 0; sample < 3; sample++) {
    const before = process.threadCpuUsage();
    let calls = 0;
    let spentMicros = 0;
    do {
      run();
      calls++;
      const spent = process.threadCpuUsage(before);
      spentMicros = spent.user + spent.system;
    } while (spentMicros < 20_000);
    least = Math.min(least, spentMicros / calls);
  }
  return least;
}

/**
 * Doubles the input from 5k to 320k characters, bounding each size's CPU before growing it
 * further, then bounds the least growth over the 5k baseline re-timed beside the largest size.
 */
function expectLinear(run: (input: string) => unknown, make: (size: number) => string): void {
  const baseline = make(5_000);
  const growth: number[] = [];
  for (let size = 5_000; size <= 320_000; size *= 2) {
    const input = make(size);
    const micros = cpuMicros(() => run(input));
    expect(micros, `CPU µs per call at ${size} characters`).toBeLessThan(size / 2);
    if (size === 320_000) {
      for (let pair = 0; pair < 2; pair++) {
        const baselineMicros = cpuMicros(() => run(baseline));
        growth.push(cpuMicros(() => run(input)) / Math.max(baselineMicros, 0.001));
      }
    }
  }
  expect(Math.min(...growth)).toBeLessThan(256);
}

describe('htmlToText — conversion cost (timing)', () => {
  const shapes: [string, (size: number) => string][] = [
    ['one long line ending in a break', (size) => `${'§1 x'.repeat(size / 4)}\ny`],
    ['breaks throughout', (size) => '  \r\n'.repeat(size / 4)],
    ['deep unclosed inline nesting', (size) => `${'<b>'.repeat(size / 3)}x`],
    ['deep unclosed list nesting', (size) => `${'<ul><li>'.repeat(size / 8)}x`],
    ['nested tag openers', (size) => `${'<a'.repeat(size / 4)}${'>'.repeat(size / 4)}`],
    ['ampersands with no semicolon', (size) => '&'.repeat(size)],
    ['numeric openers with no semicolon', (size) => '&#'.repeat(size / 2)],
    ['an unclosed comment before long text', (size) => `<!--${'x '.repeat(size / 2)}`],
    ['many CDATA sections', (size) => '<![CDATA[x]]>'.repeat(size / 13)],
    ['unfinished CDATA with repeated openers', (size) => '<![CDATA['.repeat(size / 9)],
    ['an unclosed script before long text', (size) => `<script>${'x '.repeat(size / 2)}`],
    ['one huge attribute value', (size) => `<a href="${'x&amp;'.repeat(size / 6)}">y</a>`],
    ['many tiny tags', (size) => '<i>x</i>'.repeat(size / 8)],
    ['many links', (size) => '<a href=u>x y</a>'.repeat(size / 17)],
  ];

  it.each(shapes)('stays linear on %s', { timeout: 0 }, (_label, make) => {
    expectLinear((input) => html(input), make);
  });
});

describe('USGS text rendering cost (timing)', () => {
  /** Plain text read from a product and rendered into content[], as the detail path does. */
  const render = (bytes: string) =>
    formatEventDetail({ notices: projectTexts([inline(bytes, 'text/plain')]) });
  const shapes: [string, (size: number) => string][] = [
    ['one long line ending in a break', (size) => `${'§1 x'.repeat(size / 4)}\ny`],
    ['breaks throughout', (size) => `a${'  \r\n'.repeat(size / 4)}b`],
    ['one whitespace run inside the text', (size) => `a${' '.repeat(size)}b`],
    ['escapable characters', (size) => '*`'.repeat(size / 2)],
    ['autolink openers', (size) => 'www.@://'.repeat(size / 8)],
  ];

  it.each(shapes)('stays linear on %s', { timeout: 0 }, (_label, make) => {
    expectLinear(render, make);
  });
});

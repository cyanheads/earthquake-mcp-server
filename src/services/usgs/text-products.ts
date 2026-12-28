/**
 * @fileoverview USGS text products — `general-header` notices, the `impact-text` observed
 * impact, and `general-text` summaries. Each reads only the text a product carries inline
 * under its `""` content entry on the single-event response, so none costs a request; a
 * product whose text is published only at a URL is skipped. HTML becomes plain text.
 * @module services/usgs/text-products
 */

import { Tokenizer } from 'htmlparser2';
import { maybe, nonBlank, productUpdateTimeIso } from './product-fields.js';
import type {
  EarthquakeEventDetail,
  EventText,
  ImpactStatement,
  UsgsProduct,
  UsgsTextProductProperties,
} from './types.js';

type ProductContents = NonNullable<UsgsProduct['contents']>;

/** Elements that open and close a paragraph of their own. */
const PARAGRAPH_ELEMENTS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'center',
  'details',
  'div',
  'dl',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'main',
  'nav',
  'p',
  'pre',
  'section',
  'summary',
  'table',
]);

/** Elements that start and end on their own line. */
const LINE_ELEMENTS = new Set(['caption', 'dd', 'dt', 'tr']);

/** Elements whose content a browser does not show; the tokenizer reads each as raw text. */
const HIDDEN_ELEMENTS = new Set(['script', 'style', 'title']);

/** ASCII whitespace, which HTML collapses, and the no-break space, which plain text has no use for. */
function isSpace(code: number): boolean {
  return code === 32 || code === 10 || code === 9 || code === 13 || code === 12 || code === 160;
}

/**
 * Resolve a link or image reference the way a browser reads it from the product's own
 * location: a reference naming one of the product's content files is that file's URL, and
 * any other relative reference resolves against the directory those files share. Without a
 * content URL to anchor it, a relative reference stays as published. Blank yields undefined.
 */
function urlResolver(contents: ProductContents): (reference: string) => string | undefined {
  let base: string | undefined;
  for (const [name, entry] of Object.entries(contents)) {
    const url = entry?.url;
    if (name !== '' && typeof url === 'string' && url.endsWith(`/${name}`)) {
      base = url.slice(0, url.length - name.length);
      break;
    }
  }
  return (reference) => {
    const trimmed = reference.trim();
    if (trimmed === '') return;
    const named = Object.hasOwn(contents, trimmed) ? contents[trimmed]?.url : undefined;
    if (typeof named === 'string') return named;
    if (base === undefined || URL.canParse(trimmed)) return trimmed;
    return URL.parse(trimmed, base)?.href ?? trimmed;
  };
}

/**
 * Convert an HTML fragment to plain text with htmlparser2's streaming tokenizer: whitespace
 * collapses as a browser collapses it, entities decode, `script`, `style`, and `title` text is
 * dropped, headings and other blocks become paragraphs separated by a blank line, `br` breaks
 * the line, list items start with `- ` (`1. ` in an ordered list), a superscript letter or
 * digit starts with `^`, and a link or image keeps its URL in parentheses after its text.
 * CDATA keeps its literal text, including an unfinished section's tail. Conversion stays
 * linear because each span is consumed once without searching the open-element stack.
 */
export function htmlToText(
  html: string,
  resolveUrl: (reference: string) => string | undefined,
): string {
  const out: string[] = [];
  let started = false;
  /** Line breaks owed before the next word: 1 ends the line, 2 ends the paragraph. */
  let breaks = 0;
  let space = false;
  let marker: string | undefined;
  /** A `sup` opened and wrote nothing yet: a letter or digit leading it gets a `^`. */
  let superscript = false;
  let hidden = false;
  /** Open lists, innermost last: an ordered list's count of items so far, or undefined. */
  const lists: (number | undefined)[] = [];
  let link: { url: string | undefined; label: string[] } | undefined;

  let tag = '';
  let attribute = '';
  let value = '';
  let href: string | undefined;
  let src: string | undefined;
  let alt: string | undefined;

  const write = (piece: string) => {
    out.push(piece);
    link?.label.push(piece);
  };
  const word = (piece: string) => {
    if (started) {
      if (breaks > 0) write(breaks === 1 ? '\n' : '\n\n');
      else if (space) write(' ');
    }
    if (marker !== undefined) write(marker);
    // A footnote mark glued to a number would read as more digits ("Dec 29<sup>1</sup>");
    // a symbol such as ® cannot, so it is written as is.
    if (superscript && /^[\p{L}\p{N}]/u.test(piece)) write('^');
    write(piece);
    started = true;
    breaks = 0;
    space = false;
    marker = undefined;
    superscript = false;
  };
  const text = (chunk: string) => {
    if (hidden) return;
    let start = 0;
    for (let index = 0; index < chunk.length; index++) {
      if (!isSpace(chunk.charCodeAt(index))) continue;
      if (index > start) word(chunk.slice(start, index));
      space = true;
      start = index + 1;
    }
    if (start < chunk.length) word(chunk.slice(start));
  };
  const owe = (count: 1 | 2) => {
    if (started && count > breaks) breaks = count;
  };
  const lineBreak = () => {
    if (started) breaks = Math.min(2, breaks + 1);
  };
  const closeLink = () => {
    if (link === undefined) return;
    const { url, label } = link;
    link = undefined;
    if (url === undefined) return;
    const shown = label.join('').trim();
    if (shown === '') word(url);
    else if (shown !== url) write(` (${url})`);
  };
  const image = () => {
    const url = src === undefined ? undefined : resolveUrl(src);
    const caption = alt?.trim() ? alt : undefined;
    if (caption !== undefined) text(caption);
    if (url === undefined) return;
    if (caption === undefined) word(url);
    else write(` (${url})`);
  };
  const open = (name: string) => {
    if (HIDDEN_ELEMENTS.has(name)) {
      hidden = true;
    } else if (name === 'br') {
      lineBreak();
    } else if (name === 'a') {
      closeLink();
      link = { url: href === undefined ? undefined : resolveUrl(href), label: [] };
    } else if (name === 'img') {
      image();
    } else if (name === 'sup') {
      superscript = true;
    } else if (name === 'ul' || name === 'ol') {
      owe(lists.length > 0 ? 1 : 2);
      lists.push(name === 'ol' ? 0 : undefined);
    } else if (name === 'li') {
      owe(1);
      const count = lists.at(-1);
      if (count === undefined) {
        marker = '- ';
      } else {
        lists[lists.length - 1] = count + 1;
        marker = `${count + 1}. `;
      }
    } else if (PARAGRAPH_ELEMENTS.has(name)) {
      owe(2);
    } else if (LINE_ELEMENTS.has(name)) {
      owe(1);
    } else if (name === 'td' || name === 'th') {
      space = true;
    }
  };
  const close = (name: string) => {
    if (HIDDEN_ELEMENTS.has(name)) {
      hidden = false;
    } else if (name === 'br') {
      // A browser reads `</br>` as `<br>`.
      lineBreak();
    } else if (name === 'a') {
      closeLink();
    } else if (name === 'sup') {
      superscript = false;
    } else if (name === 'ul' || name === 'ol') {
      // An item that wrote nothing leaves no marker for the text after it.
      marker = undefined;
      lists.pop();
      owe(lists.length > 0 ? 1 : 2);
    } else if (name === 'li') {
      marker = undefined;
      owe(1);
    } else if (LINE_ELEMENTS.has(name)) {
      owe(1);
    } else if (PARAGRAPH_ELEMENTS.has(name)) {
      owe(2);
    }
  };
  const wanted = () =>
    (tag === 'a' && attribute === 'href') ||
    (tag === 'img' && (attribute === 'src' || attribute === 'alt'));
  const ignore = () => {};

  const tokenizer = new Tokenizer(
    { decodeEntities: true },
    {
      ontext: (start, end) => text(html.slice(start, end)),
      ontextentity: (codepoint) => text(String.fromCodePoint(codepoint)),
      onopentagname: (start, end) => {
        tag = html.slice(start, end).toLowerCase();
        href = undefined;
        src = undefined;
        alt = undefined;
      },
      onattribname: (start, end) => {
        attribute = html.slice(start, end).toLowerCase();
        value = '';
      },
      onattribdata: (start, end) => {
        if (wanted()) value += html.slice(start, end);
      },
      onattribentity: (codepoint) => {
        if (wanted()) value += String.fromCodePoint(codepoint);
      },
      onattribend: () => {
        // The first occurrence of a repeated attribute is the one a browser keeps.
        if (!wanted()) return;
        if (attribute === 'href') href ??= value;
        else if (attribute === 'src') src ??= value;
        else alt ??= value;
      },
      // HTML ignores a self-closing slash on these elements, so `<p/>` opens a paragraph.
      onopentagend: () => open(tag),
      onselfclosingtag: () => open(tag),
      onclosetag: (start, end) => close(html.slice(start, end).toLowerCase()),
      oncdata: (start, end, endOffset) => text(html.slice(start, end - endOffset)),
      oncomment: (start, end, endOffset) => {
        /** In HTML mode the tokenizer reports unfinished CDATA as a comment starting
         * just after `<!`. A real comment can also begin with `[CDATA[`. */
        if (endOffset === 0 && html.startsWith('<![CDATA[', start - 2)) {
          text(html.slice(start + '[CDATA['.length, end));
        }
      },
      ondeclaration: ignore,
      onprocessinginstruction: ignore,
      onend: ignore,
    },
  );
  tokenizer.write(html);
  tokenizer.end();
  closeLink();
  return out.join('').trim();
}

/** Whether a content type names plain text; USGS labels its HTML text products `"1"`. */
function isPlainText(contentType: unknown): boolean {
  return (
    typeof contentType === 'string' &&
    contentType.split(';', 1)[0]?.trim().toLowerCase() === 'text/plain'
  );
}

/**
 * The text a product carries inline: plain text as published with its line endings
 * normalized and its ends trimmed, anything else converted from HTML. Undefined when the
 * `""` entry holds no inline bytes or the text is blank.
 */
function productText(product: UsgsProduct): string | undefined {
  const contents = product.contents;
  const inline = contents?.[''];
  if (contents === undefined || typeof inline?.bytes !== 'string') return;
  const text = isPlainText(inline.contentType)
    ? inline.bytes.replace(/\r\n?/g, '\n').trim()
    : htmlToText(inline.bytes, urlResolver(contents));
  return text === '' ? undefined : text;
}

/**
 * Every product of one text type that carries inline text, in upstream order, with the
 * publication time and review state each product reports.
 */
export function projectTexts(products: readonly UsgsProduct[] | undefined): EventText[] {
  return (products ?? []).flatMap((product) => {
    const text = productText(product);
    if (text === undefined) return [];
    const properties = product.properties as UsgsTextProductProperties | undefined;
    return [
      {
        text,
        ...maybe('version_updated', productUpdateTimeIso(product.updateTime)),
        ...maybe('review_status', nonBlank(properties?.['review-status'])),
      },
    ];
  });
}

/** Preserve USGS order and the first publication metadata for each distinct converted text. */
export function projectObservedImpact(
  products: readonly UsgsProduct[] | undefined,
): EarthquakeEventDetail['observed_impact'] {
  if (!products?.length) return;
  const seen = new Set<string>();
  let first: EarthquakeEventDetail['observed_impact'];
  for (const product of products) {
    const text = productText(product);
    if (text === undefined || seen.has(text)) continue;
    seen.add(text);
    const statement: ImpactStatement = {
      text,
      ...maybe('version_updated', productUpdateTimeIso(product.updateTime)),
    };
    if (first) {
      first.other_statements ??= [];
      first.other_statements.push(statement);
    } else first = statement;
  }
  return first;
}

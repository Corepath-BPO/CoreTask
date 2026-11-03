/**
 * CoreTask's rich text as the markup Asana takes in `html_notes` and a
 * comment's `html_text` — the importer's `asanaHtml` the other way round.
 *
 * Asana's is a small XML dialect inside `<body>`: no paragraphs, a bare
 * newline between lines, and only the tags below. Anything else, or markup
 * that is not well-formed XML, and Asana refuses the whole write. So every tag
 * is rebuilt rather than copied, text is escaped for XML, and what Asana has
 * no tag for keeps its words and loses its formatting.
 *
 * A mention becomes Asana's link to that person when they have an Asana
 * account; otherwise it stays as "@Name". An image stays only when it is a
 * file Asana already has.
 */

/** The Asana gid of a CoreTask person or attachment, when it has one. */
export type GidLookup = (id: string) => string | undefined;

export interface AsanaHtmlLookups {
  person: GidLookup;
  attachment: GidLookup;
}

/** CoreTask's tags and the Asana tag each one becomes. */
const SAME: Record<string, string> = {
  strong: 'strong',
  b: 'strong',
  em: 'em',
  i: 'em',
  u: 'u',
  s: 's',
  strike: 's',
  del: 's',
  code: 'code',
  pre: 'pre',
  blockquote: 'blockquote',
  ul: 'ul',
  ol: 'ol',
  li: 'li',
  h1: 'h1',
  h2: 'h2',
  h3: 'h2',
  h4: 'h2',
  h5: 'h2',
  h6: 'h2',
};

/** Tags that end a line of their own in Asana. */
const BLOCK = new Set(['ul', 'ol', 'h1', 'h2', 'blockquote', 'pre']);

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

const MENTION = /<span\b[^>]*\bdata-mention="([^"]+)"[^>]*>([\s\S]*?)<\/span>/gi;
const TOKEN = /<(\/?)([a-z][a-z0-9]*)\b([^>]*)>|([^<]+)/gi;
/**
 * Markup the editor writes. A stray `<` in a sentence — "a < b" — is text,
 * as `looksLikeHtml` reads it when a description is saved.
 */
const EDITOR_TAG =
  /<\/?(p|br|strong|b|em|i|u|s|strike|del|ul|ol|li|a|code|pre|h[1-6]|blockquote|hr|div|span|img)\b[^>]*>/i;

export function toAsanaHtml(html: string | null | undefined, lookups: AsanaHtmlLookups): string {
  return `<body>${asanaInner(html, lookups)}</body>`;
}

/** A comment, said to be from `author`: the token's owner posts every one. */
export function asanaComment(html: string, author: string, lookups: AsanaHtmlLookups): string {
  const inner = asanaInner(html, lookups);
  const by = `<strong>${xmlText(`${author} (in CoreTask):`)}</strong>`;
  return `<body>${inner ? `${by}\n${inner}` : by}</body>`;
}

function asanaInner(html: string | null | undefined, lookups: AsanaHtmlLookups): string {
  if (!html) return '';
  // Text from before the editor: lines, no markup.
  if (!EDITOR_TAG.test(html)) return xmlText(html).trim();

  const source = html.replace(MENTION, (_whole, userId: string, label: string) => {
    const gid = lookups.person(userId);
    // A placeholder the token keeps until the tokens below are read.
    return gid ? `<asanamention gid="${gid}">` : stripTags(label);
  });

  let out = '';
  /** Open Asana tags, so every one is closed, and in order. */
  const open: string[] = [];
  let inItem = 0;

  for (const match of source.matchAll(TOKEN)) {
    const [, closing, rawName, attributes = '', text] = match;
    if (text !== undefined) {
      const words = xmlText(decode(text));
      out += inItem > 0 ? words.replace(/\n/g, ' ') : words;
      continue;
    }

    const name = (rawName ?? '').toLowerCase();
    if (name === 'asanamention') {
      const gid = /gid="([^"]+)"/.exec(attributes)?.[1];
      if (gid) out += `<a data-asana-gid="${xmlAttribute(gid)}"/>`;
      continue;
    }
    if (name === 'br') {
      out += inItem > 0 ? ' ' : '\n';
      continue;
    }
    if (name === 'hr') {
      out += '<hr/>';
      continue;
    }
    if (name === 'img') {
      const id = /data-attachment="([^"]+)"/i.exec(attributes)?.[1];
      const gid = id ? lookups.attachment(id) : undefined;
      if (gid) out += `<img data-asana-gid="${xmlAttribute(gid)}"/>`;
      continue;
    }
    if (name === 'p' || name === 'div') {
      if (closing) out += inItem > 0 ? ' ' : '\n';
      continue;
    }
    if (name === 'a') {
      if (closing) {
        if (open.at(-1) === 'a') out += close(open);
        continue;
      }
      const href = /href="([^"]*)"/i.exec(attributes)?.[1];
      const url = href ? decode(href) : '';
      if (/^(https?:|mailto:)/i.test(url)) {
        out += `<a href="${xmlAttribute(url)}">`;
        open.push('a');
      }
      continue;
    }

    const tag = SAME[name];
    if (!tag) continue;
    if (closing) {
      const at = open.lastIndexOf(tag);
      if (at === -1) continue;
      // Close what was opened inside it first, so the XML stays well-formed.
      while (open.length > at) {
        const closed = open.at(-1);
        out += close(open);
        if (closed === 'li') inItem -= 1;
      }
      if (BLOCK.has(tag)) out += '\n';
      continue;
    }
    if (BLOCK.has(tag) && out !== '' && !out.endsWith('\n')) out += '\n';
    out += `<${tag}>`;
    open.push(tag);
    if (tag === 'li') inItem += 1;
  }
  while (open.length > 0) out += close(open);

  return tidy(out);
}

function close(open: string[]): string {
  return `</${open.pop()}>`;
}

/**
 * A line break after the tags it fell inside rather than before them, no
 * blank lines at either end, no space before a break, no run of three.
 */
function tidy(out: string): string {
  return out
    .replace(/[ \t]+\n/g, '\n')
    .replace(/ +<\/li>/g, '</li>')
    .replace(/(\n+)((?:<\/[a-z0-9]+>)+)/g, '$2$1')
    .replace(/\n+(<\/(ul|ol|li|blockquote|pre)>)/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\n+$/g, '');
}

function stripTags(html: string): string {
  return html.replace(/<[^>]*>/g, '');
}

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
    if (code.startsWith('#x') || code.startsWith('#X')) {
      return String.fromCodePoint(parseInt(code.slice(2), 16));
    }
    if (code.startsWith('#')) return String.fromCodePoint(parseInt(code.slice(1), 10));
    return ENTITIES[code.toLowerCase()] ?? entity;
  });
}

function xmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function xmlAttribute(text: string): string {
  return xmlText(text).replace(/"/g, '&quot;');
}

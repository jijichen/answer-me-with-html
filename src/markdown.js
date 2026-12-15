// Markdown → HTML (GFM). Extras: $…$ and $$ math (math.js); tables get a horizontally scrolling wrapper and opt in to sort / filter
// with a following {table ...} line; status words in cells render as badges; an image on its own line becomes a captioned figure;
// raw HTML is filtered (see raw-html.js): a placeholder such as <host> shows as text, tags that break the page are escaped, event handlers and javascript: links are removed.

import { Marked, Lexer } from 'marked';
import { filterBlocks, filterInline } from './raw-html.js';
import { mathExtension } from './math.js';
import { parseAttrs } from './attrs.js';
import { esc } from './svg/text.js';

// What the raw-HTML filter changed while collectHtmlNotes is running. Rendering is synchronous, so nothing leaks between calls.
let sink = null;
const note = (at, message) => sink?.push({ at, message });

// Whether $ starts a formula (src/math.js). A video draft turns it off: scenes have no math styles.
let mathOn = true;

// Runs render() and returns its result with the notes about the raw HTML it changed: [{ at, message }], at being the tag as the draft wrote it.
// A formula that Temml cannot read adds a note too, { at, message, math: true }, at being the formula as the draft wrote it.
export function collectHtmlNotes(render, { math = true } = {}) {
  const outer = sink;
  const outerMath = mathOn;
  const notes = [];
  sink = notes;
  mathOn = math;
  try {
    return { result: render(), notes };
  } finally {
    sink = outer;
    mathOn = outerMath;
  }
}

const marked = new Marked({ gfm: true });
// parseInline reads one run of inline text and hands the hook inline tokens, so it gets its own parser.
const inline = new Marked({ gfm: true });

const TABLE_ATTR = /^\{table\s+([^{}]*)\}$/;
let tableUi;
let tableInteractive = true;

// A {table ...} line immediately after a table configures that table. Marked reads an unseparated line as a final row;
// a line after a blank is a paragraph. parseAttrs keeps bare flags and key=value options in one syntax, so later options
// such as widths= do not need a second parser.
function tableOptions(tokens) {
  for (let k = 0; k < tokens.length; k++) {
    const token = tokens[k];
    if (token.type === 'table') {
      const row = token.rows.at(-1);
      const rowOption = row?.[0]?.text.trim().match(TABLE_ATTR);
      const rowMatch = rowOption && row.length > 1 && row.slice(1).every((cell) => !cell.text.trim()) && rowOption;
      const nextIndex = tokens.findIndex((candidate, index) => index > k && candidate.type !== 'space');
      const next = tokens[nextIndex];
      const paragraphMatch = next?.type === 'paragraph' && next.text.trim().match(TABLE_ATTR);
      const match = rowMatch || paragraphMatch;
      if (match) {
        const options = parseAttrs(match[1]);
        if (['sort', 'filter'].some((flag) => options[flag] === true)) {
          token.amTable = options;
          if (rowMatch) token.rows.pop();
          else tokens.splice(nextIndex, 1);
        } else {
          note(match[0], 'unrecognized table option; use {table sort}, {table filter}, or {table sort filter}');
        }
      } else if (rowOption && !['sort', 'filter'].some((flag) => parseAttrs(rowOption[1])[flag] === true)) {
        note(rowOption[0], 'unrecognized table option; use {table sort}, {table filter}, or {table sort filter}');
      }
    } else if (token.type === 'list') {
      token.items.forEach((item) => tableOptions(item.tokens));
    } else if (token.type === 'blockquote') {
      tableOptions(token.tokens);
    }
  }
  return tokens;
}

// The token passes of md() and mdInline(). codeSpans() runs them too, so it sees the tokens the page renders.
const blockPass = (tokens) => filterBlocks(tableOptions(tokens), { lex: (source) => tableOptions(marked.lexer(source)), note });
const inlinePass = (tokens) => filterInline(tokens, note);
marked.use({ hooks: { processAllTokens: blockPass } });
inline.use({ hooks: { processAllTokens: inlinePass } });
marked.use({ extensions: [{
  name: 'table',
  renderer(token) {
    if (!tableInteractive || !token.amTable) return false;
    const flags = ['sort', 'filter'].filter((flag) => token.amTable[flag] === true);
    if (!flags.length) return false;
    const table = this.parser.renderer.table(token).replace('<table>', `<table data-am-table="${flags.join(' ')}">`);
    if (!token.amTable.filter) return table;
    const label = esc(tableUi?.filter ?? 'Filter table');
    return `<div class="am-table-controls" hidden><label class="am-table-filter"><span>${label}</span><input type="search" data-am-table-filter aria-label="${label}"></label></div>${table}`;
  },
}] });
const math = mathExtension({ enabled: () => mathOn, note: (at, message) => sink?.push({ at, message, math: true }) });
marked.use(math);
inline.use(math);

const STATUS = {
  ok: { cls: 'ok', icon: '✓', name: 'ok' },
  no: { cls: 'no', icon: '✗', name: 'no' },
  warn: { cls: 'warn', icon: '!', name: 'warning' },
};
const STATUS_ALIAS = { '✓': 'ok', '✔': 'ok', '✗': 'no', '✘': 'no', '⚠': 'warn' };

export function statusHtml(word, label = '') {
  const kind = STATUS[STATUS_ALIAS[word] ?? word];
  if (!kind) return null;
  const text = label.trim();
  return `<span class="am-status am-status--${kind.cls}"><span class="am-status-icon" role="img" aria-label="${kind.name}">${kind.icon}</span>${text ? `<span class="am-status-text">${text}</span>` : ''}</span>`;
}

// A paragraph that holds only an image becomes a figure; the alt text is its caption.
const IMAGE_ONLY = /<p>\s*(<img\b[^>]*>)\s*<\/p>/g;

// The status word must open the cell; the label after it may hold inline HTML (code, em, strong, a) but never crosses a cell boundary.
const CELL_STATUS = /<td([^>]*)>\s*(ok|no|warn|✓|✔|✗|✘|⚠)(?:\s+((?:(?!<\/?td\b)[\s\S])*?))?\s*<\/td>/g;

function figure(img) {
  const alt = img.match(/\salt="([^"]*)"/)?.[1];
  return `<figure class="am-figure">${img}${alt ? `<figcaption>${alt}</figcaption>` : ''}</figure>`;
}

// External links open in a new tab: a page is often read inside an iframe (a chat viewer, a synced-vault preview),
// where navigating the frame itself to another site fails on X-Frame-Options / CSP frame-ancestors. In-page anchors
// (#…) still work inside the frame, so they stay without target, and relative links are left alone. A link that
// already carries target or rel keeps its own attributes; only the missing one is added.
// A quoted attribute value may hold a > (for example title="a > b"), so the tag match must not end on it.
const EXTERNAL_ANCHOR = /<a\b(?:[^>"']|"[^"]*"|'[^']*')*>/g;
export function externalLinks(html) {
  return String(html ?? '').replace(EXTERNAL_ANCHOR, (tag) => {
    const href = tag.match(/\bhref=(["'])(.*?)\1/);
    if (!href || !/^https?:\/\//i.test(href[2])) return tag;
    let out = tag;
    if (!/\btarget\s*=/.test(tag)) out = out.replace('<a', '<a target="_blank"');
    if (!/\brel\s*=/.test(tag)) out = out.replace('<a', '<a rel="noopener noreferrer"');
    return out;
  });
}

const PROSE_STATUS = /<(?:p|li)>\s*(ok|no|warn)\s+((?:<[^>]+>)*\p{Lu}[^<\n]*)/gu;
const MARK = { ok: '✓', no: '✗', warn: '⚠' };
const plainText = (html) => html.replace(/<[^>]+>/g, '');

function noteProseStatus(html) {
  for (const [, word, rest] of html.matchAll(PROSE_STATUS)) {
    const start = `${word} ${plainText(rest)}`;
    note(start, `"${start.length > 40 ? `${start.slice(0, 37)}...` : start}" opens with the status word "${word}", which makes a badge only in a table cell, so the page shows the word as text. Write ${MARK[word]} for the mark, or remove the word`);
  }
}

function noteNoPhrase(word, label) {
  const text = plainText(label).trim();
  if (word !== 'no' || !/^\p{Ll}/u.test(text) || /^not\b/.test(text)) return;
  note(`no ${text}`, `the table cell "no ${text}" shows as the status ✗ ${text}. To keep the words, write "No ${text}"; to keep the status, write "✗ ${text}"`);
}

function decorate(html) {
  noteProseStatus(html);
  return externalLinks(html
    .replace(/<table data-am-table=/g, '<div class="am-table-wrap"><table data-am-table=')
    .replace(/<table>/g, '<div class="am-table-wrap"><table>')
    .replace(/<\/table>/g, '</table></div>')
    .replace(IMAGE_ONLY, (_, img) => figure(img))
    .replace(CELL_STATUS, (_, attrs, word, label = '') => {
      noteNoPhrase(word, label);
      return `<td${attrs}>${statusHtml(word, label)}</td>`;
    }));
}

// CommonMark takes a space in a link destination only inside <…>, so marked would leave ![alt](a b.png) as text. Wrap such a destination; code spans are skipped.
// A destination may hold balanced (…) such as "Screenshot (1).png".
const SPACED_IMAGE = /(`[^`\n]*`)|(!\[[^\]\n]*\]\()\s*((?:[^()<>"\n]|\([^()<>"\n]*\))*?)(\s+"[^"\n]*")?\s*\)/g;

function wrapSpacedImages(text) {
  return text.replace(SPACED_IMAGE, (whole, code, head, dest, title = '') => (code || !/\s/.test(dest) ? whole : `${head}<${dest}>${title})`));
}

export function md(text, { ui, interactive = true } = {}) {
  const outerUi = tableUi;
  const outerInteractive = tableInteractive;
  tableUi = ui?.table;
  tableInteractive = interactive;
  try {
    return decorate(marked.parse(wrapSpacedImages(String(text ?? ''))));
  } finally {
    tableUi = outerUi;
    tableInteractive = outerInteractive;
  }
}

// Every inline code span the page shows, in source order: [{ text, line }], line being the 0-based line of the span in text. Code blocks
// hold no spans, and image alt text shows as plain text, so neither gives one.
// The lexer and token passes are those of md(), or of mdInline() with inline: true, so a span here is a span on the page. The notes
// those passes make are dropped: they belong to the render, not to this read.
// Each token is found by its raw text inside its parent's part of the source, after the sibling before it. So a span's text that
// also stands in a link title, a link destination or alt text earlier in the source cannot take its place. A token whose raw text
// is not in the source as written (lines of a quote, without the >) leaves its children to search the rest of its parent's part.
// Spans are located in the same wrapped text the lexer reads; wrapping adds no line, so the line counts in text too.
export function codeSpans(text, { inline: inlineField = false } = {}) {
  const source = wrapSpacedImages(String(text ?? ''));
  const spans = [];
  const lineAt = (index) => source.slice(0, index).split('\n').length - 1;
  // { at, length } of the earliest place of raw in source[from, to), or null. A table cell drops the \\ of an escaped pipe before it is
  // lexed, so a raw text with a | is looked for with the pipes escaped too.
  const find = (raw, from, to) => {
    const places = (raw.includes('|') ? [raw, raw.replaceAll('|', '\\|')] : [raw])
      .map((written) => ({ at: source.indexOf(written, from), length: written.length }))
      .filter(({ at, length }) => at >= 0 && at + length <= to);
    return places.sort((a, b) => a.at - b.at)[0] ?? null;
  };
  // Walks tokens inside source[from, to) and returns where the last one found ends.
  const walk = (tokens, from, to) => {
    let cursor = from;
    for (const token of Array.isArray(tokens) ? tokens : []) {
      const found = token.raw ? find(token.raw, cursor, to) : null;
      const start = found ? found.at : cursor;
      const end = found ? found.at + found.length : to;
      let inner = start;
      if (token.type === 'codespan') spans.push({ text: token.text, line: lineAt(start) });
      else if (token.type !== 'image') {
        inner = walk(token.tokens, inner, end);
        inner = walk(token.items, inner, end);
        for (const row of [token.header, ...(token.rows ?? [])]) {
          for (const cell of Array.isArray(row) ? row : []) inner = walk(cell.tokens, inner, end);
        }
      }
      cursor = found ? end : Math.max(cursor, inner);
    }
    return cursor;
  };
  const outer = sink;
  sink = null;
  try {
    walk(inlineField ? inlinePass(Lexer.lexInline(source, inline.defaults)) : blockPass(marked.lexer(source)), 0, source.length);
  } finally {
    sink = outer;
  }
  return spans;
}

export function mdInline(text) {
  return externalLinks(inline.parseInline(wrapSpacedImages(String(text ?? ''))));
}

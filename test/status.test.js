// Status badges in table cells: a screen reader reads the status word, and a sighted reader sees the same icon and text as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { md } from '../src/markdown.js';

// The text a screen reader reads for a piece of markup: an aria-hidden element is skipped, an element with role="img" reads as its
// aria-label, any other element reads as its content.
const spoken = (html) => html
  .replace(/<(\w+)[^>]*\baria-hidden="true"[^>]*>[\s\S]*?<\/\1>/g, '')
  .replace(/<(\w+)[^>]*\brole="img"[^>]*\baria-label="([^"]*)"[^>]*>[\s\S]*?<\/\1>/g, ' $2 ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();
// The text a sighted reader sees: every element reads as its content.
const seen = (html) => html.replace(/<[^>]+>/g, '').trim();
const cells = (source) => [...md(`| Item | State |\n|---|---|\n${source}`).matchAll(/<td>([\s\S]*?)<\/td>/g)].map((m) => m[1]).filter((_, i) => i % 2);

test('status: a cell with only a status word reads as that word to a screen reader', () => {
  const rows = ['ok', 'no', 'warn', '✓', '✗', '⚠'].map((w) => `| x | ${w} |`).join('\n');
  assert.deepEqual(cells(rows).map(spoken), ['ok', 'no', 'warning', 'ok', 'no', 'warning']);
});

test('status: a status word with a label reads as the word and the label', () => {
  assert.deepEqual(cells('| x | ok approved |\n| y | no see `docs` |\n| z | warn **slow** |').map(spoken), ['ok approved', 'no see docs', 'warning slow']);
});

test('status: a sighted reader sees the same icon and label as before', () => {
  assert.deepEqual(cells('| x | ok |\n| y | no |\n| z | warn |\n| w | ok approved |').map(seen), ['✓', '✗', '!', '✓approved']);
});

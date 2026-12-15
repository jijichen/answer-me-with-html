// Panel heading IDs that do not do what the draft seems to mean warn at the heading line. The IDs the page uses stay the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderDoc } from '../src/render.js';

const FM = '---\ntitle: Report\nlang: en\n---\n';
const draft = (headings) => `${FM}${headings.map((h) => `## ${h}\n\nText.\n`).join('\n')}`;
const render = (headings) => {
  const { html, stats } = renderDoc(draft(headings));
  return { ids: [...html.matchAll(/<section[^>]*\bid="panel-([^"]+)"/g)].map((m) => m[1]), notes: stats.htmlWarnings.map(({ line, message }) => ({ line, message })) };
};
const lineOf = (headings, i) => 5 + 4 * i;

test('panel IDs: a letter before a lowercase word stays in the title, and warns with the ID the panel gets', () => {
  const headings = ['First', 'H pstack playbook parity'];
  const { ids, notes } = render(headings);
  assert.deepEqual(ids, ['A', 'B']);
  assert.deepEqual(notes.map((n) => n.line), [lineOf(headings, 1)]);
  assert.match(notes[0].message, /"## H pstack playbook parity"/);
  assert.match(notes[0].message, /the ID B\b/);
  assert.match(notes[0].message, /capital letter/);
});

test('panel IDs: a letter with digits before a lowercase word warns too', () => {
  assert.deepEqual(render(['P27 lowercase title']).notes.map((n) => n.line), [5]);
});

test('panel IDs: "A miss goes" and "I think" are sentences, with no ID and no warning', () => {
  const { ids, notes } = render(['A miss goes unseen', 'I think we ship']);
  assert.deepEqual(ids, ['A', 'B']);
  assert.deepEqual(notes, []);
});

test('panel IDs: an explicit ID out of order warns once, at the first panel out of order, with the order', () => {
  const headings = ['First panel', 'Second panel', 'B Level 1', 'Fourth panel'];
  const { ids, notes } = render(headings);
  assert.deepEqual(ids, ['A', 'C', 'B', 'D']);
  assert.deepEqual(notes.map((n) => n.line), [lineOf(headings, 2)]);
  assert.match(notes[0].message, /A, C, B, D/);
});

test('panel IDs: explicit IDs written out of order warn at the first one out of order', () => {
  const headings = ['A First', 'B Second', 'H Follow-up', 'C Third', 'D Fourth'];
  const { notes } = render(headings);
  assert.deepEqual(notes.map((n) => n.line), [lineOf(headings, 3)]);
  assert.match(notes[0].message, /A, B, H, C, D/);
});

test('panel IDs: an automatic ID that skips a later explicit one warns at the explicit one', () => {
  const headings = ['pstack first, no letter', 'A Alpha second'];
  const { ids, notes } = render(headings);
  assert.deepEqual(ids, ['B', 'A']);
  assert.deepEqual(notes.map((n) => n.line), [lineOf(headings, 1)]);
});

test('panel IDs: IDs in order, with gaps, or outside the A to Z series do not warn', () => {
  for (const headings of [['One', 'Two', 'Three'], ['A One', 'C Two', 'D Three'], ['A One', 'B2 Two', 'B Three'], ['A Where data goes', 'B 三次握手', 'C1 `npm` scripts']]) {
    assert.deepEqual(render(headings).notes, [], headings.join(' / '));
  }
});

// Author mistakes that render without an error but not as the draft meant: each one warns with its draft line, and the page is
// still written the same way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderDoc } from '../src/render.js';

const FM = '---\ntitle: Report\nlang: en\n---\n';
const render = (body, fm = FM) => renderDoc(`${fm}${body}`);
const notes = (body, fm) => {
  const { stats } = render(body, fm);
  return [...stats.htmlWarnings, ...stats.componentWarnings].map(({ line, message }) => ({ line, message }));
};
const lines = (body, fm) => notes(body, fm).map((n) => n.line);

const chart = (unit) => `## A Cases\n\`\`\`chart bar ${unit}\nMon | 16\nTue | 13\n\`\`\`\n`;

test('author warnings: a chart unit that is a word and has no leading space warns at the chart line', () => {
  assert.deepEqual(lines(chart('unit=cases')), [6]);
  const [warning] = notes(chart('unit=cases'));
  assert.match(warning.message, /unit=cases/);
  assert.match(warning.message, /"16cases"/);
  assert.match(warning.message, /unit=" cases"/);
});

test('author warnings: a chart unit with a leading space, a symbol or a percent sign does not warn', () => {
  for (const unit of ['unit=" cases"', 'unit=ms', 'unit=s', 'unit=%', 'unit=KB', 'unit=MB', 'unit=GB', 'unit=px', 'unit=req/s', '']) {
    assert.deepEqual(notes(chart(unit)), [], unit);
  }
});

test('author warnings: a paragraph or list item that opens with a status word and a sentence warns at its line', () => {
  const body = '## A Results\nwarn The 90% target is not met.\n\n- ok All tests pass\n- no The cache is cold\n';
  assert.deepEqual(lines(body), [6, 8, 9]);
  assert.match(notes(body)[0].message, /"warn"/);
  assert.match(notes(body)[0].message, /table cell/);
});

test('author warnings: prose that starts with a lowercase no, a capital, or a status mark does not warn', () => {
  assert.deepEqual(notes('## A Results\n- no retries\n- ok to merge\n\nNo one uses it.\n\n⚠ The target is not met.\n\n| Topic | State |\n|---|---|\n| cache | warn open |\n'), []);
});

test('author warnings: a no cell whose words read as a phrase warns at its row, and still shows the status', () => {
  const body = '## A Coverage\n| Topic | State |\n|---|---|\n| App update | no gap |\n| Session | no icon |\n| Config | no change needed |\n';
  assert.deepEqual(lines(body), [8, 9, 10]);
  const [first] = notes(body);
  assert.match(first.message, /"no gap"/);
  assert.match(first.message, /✗ gap/);
  assert.match(first.message, /No gap/);
  assert.match(render(body).html, /am-status--no"><span class="am-status-icon"[^>]*>✗<\/span><span class="am-status-text">gap<\/span>/);
});

test('author warnings: a status cell with a capitalized, negated or non-Latin label, or a status mark, does not warn', () => {
  const cells = ['no', 'ok', 'warn', 'no Not approved', 'no not used', 'no 不参与', 'ok approved', 'warn open', 'ok steps 1, 2', '✗ gap', 'No gap'];
  assert.deepEqual(notes(`## A Coverage\n| Topic | State |\n|---|---|\n${cells.map((c) => `| x | ${c} |`).join('\n')}\n`), []);
});

test('author warnings: a subtitle with Markdown warns at its frontmatter line; a plain subtitle does not', () => {
  const fm = '---\ntitle: Report\nsubtitle: What `some_knob` does and **why**.\nlang: en\n---\n';
  assert.deepEqual(lines('## A Panel\nText.\n', fm), [3]);
  const [warning] = notes('## A Panel\nText.\n', fm);
  assert.match(warning.message, /subtitle/);
  for (const subtitle of ['What some_knob does and why.', 'Costs 2 * 3 = 6 units', 'See [the plan](https://example.com)']) {
    const expected = subtitle.includes('](') ? 1 : 0;
    assert.equal(notes('## A Panel\nText.\n', `---\ntitle: Report\nsubtitle: ${subtitle}\nlang: en\n---\n`).length, expected, subtitle);
  }
});

test('author warnings: the bundled examples give none of these warnings', () => {
  for (const name of ['tcp.en.md', 'tcp.md', 'ste100.md']) {
    const source = readFileSync(new URL(`../examples/${name}`, import.meta.url), 'utf8');
    const { stats } = renderDoc(source);
    const found = [...stats.htmlWarnings, ...stats.componentWarnings].filter((w) => /status|subtitle|unit=/.test(w.message));
    assert.deepEqual(found, [], name);
  }
});

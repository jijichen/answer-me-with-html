// Browser seam for the blocks inside a panel, as a reader sees them. Each test renders a draft with the renderer, opens it in
// headless Chrome at a phone and a desktop width, and measures the page. Slow and needs Chrome, so it runs only with AM_E2E=1.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { connect, devtoolsUrl, findChrome } from '../src/video/export.js';
import { renderDoc } from '../src/render.js';

const CHROME = findChrome();
const SKIP = process.env.AM_E2E !== '1'
  ? 'set AM_E2E=1 to run the browser block layout tests'
  : !CHROME ? 'no Chrome found (set AM_CHROME)' : typeof WebSocket === 'undefined' ? 'needs Node 22 (built-in WebSocket)' : false;

const DESKTOP = 1440;
const PHONE = 390;
const RESIZE_DELAY_MS = 150; // RESIZE_DELAY in src/runtime/layout-dom.js
const MIN_GAP = 6; // px of space a reader sees between two stacked blocks

const TABLE = '| Check | Result |\n|---|---|\n| Render | 0 errors |\n| Network | no request |\n';
const SQUARE = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="#ccc"/></svg>';

const spacing = (template) => `---
template: ${template}
title: Block spacing
lang: en
---
The header text.

- One item in the header

\`\`\`callout info Note
A callout right after the header list.
\`\`\`

## A Table, then text
${TABLE}
A paragraph right after the table.

${TABLE}
- A list right after the table

${TABLE}
${TABLE}
The end of the panel.

## B Callout, then key-value grid
\`\`\`callout warn Caution
A callout.
\`\`\`

\`\`\`kv cols=2
Owner: the verification skill
Renderer: the bundle
\`\`\`

## C Text, then key-value grid
\`\`\`callout info Note
A callout first, so the text is not the first block.
\`\`\`

A paragraph.

\`\`\`kv cols=2
Owner: the verification skill
Renderer: the bundle
\`\`\`

## D Figure, then text
![A square](square.svg)

A paragraph right after the figure caption.
`;

const children = ['alpha/', 'beta/', 'gamma/', 'delta/', 'epsilon/'].map((name) => `  ${name}`).join('\n');
const trees = (lang) => `---
title: List trees
lang: ${lang}
---
## A More than four children
\`\`\`tree
root/
${children}
\`\`\`

## B Asked for as a list
\`\`\`tree list
root/
  docs/
    guide.md
  src/
\`\`\`
`;

const LONG_URL = `https://www.example.com/${'a'.repeat(30)}/${'b'.repeat(30)}/${'c'.repeat(30)}`;
const LONG_ID = `JOB_CLASS:${'Nightly'.repeat(8)}Report`;
const longWords = `---
title: Long words
lang: en
---
## A Prose
See ${LONG_URL} for the log.

- The job ${LONG_ID} runs every 30 minutes.

\`\`\`callout info Note
The id ${LONG_ID} is in the callout too.
\`\`\`
`;

const limits = (lang) => `---
title: Limits ticks
lang: ${lang}
---
## A Bytes
\`\`\`limits
Image | 580031 / 524288 | bytes
Small image | 432671 / 524288 | bytes
\`\`\`
`;

let tmp;
let chrome;
let cdp;
let session;
const files = {};

const page = (method, params) => cdp.send(method, params, session);
const evaluate = async (expression) => {
  const r = await page('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(`page script error: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const open = async (file, width) => {
  await page('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
  const loaded = cdp.once('Page.loadEventFired');
  await page('Page.navigate', { url: pathToFileURL(file).href });
  await loaded;
  await evaluate('document.fonts.ready.then(() => true)');
  await sleep(RESIZE_DELAY_MS * 3); // past the late layout that fonts.ready schedules
};

// Every pair of stacked blocks in a text flow (header text, panel body, Markdown block) and the space between them.
const GAPS = `(() => {
  const out = [];
  for (const box of document.querySelectorAll('.am-intro, .am-panel-body, .am-md')) {
    const kids = [...box.children].filter((el) => {
      const cs = getComputedStyle(el);
      return el.getBoundingClientRect().height > 0 && !/^inline|none|contents/.test(cs.display) && cs.position !== 'absolute';
    });
    for (let i = 0; i + 1 < kids.length; i++) {
      const a = kids[i].getBoundingClientRect();
      const b = kids[i + 1].getBoundingClientRect();
      const name = (el) => el.tagName.toLowerCase() + (el.classList[0] ? '.' + el.classList[0] : '');
      out.push({ pair: name(kids[i]) + ' -> ' + name(kids[i + 1]), panel: kids[i].closest('.am-panel')?.id ?? 'header', gap: b.top - a.bottom });
    }
  }
  return out;
})()`;

// For each list tree: the root box, and where its trunk (the line along the start of the top-level list) starts.
const TREES = `(() => [...document.querySelectorAll('.am-tree')].map((tree) => {
  const box = tree.querySelector(':scope > .am-tree-root .am-tree-box').getBoundingClientRect();
  const first = tree.querySelector(':scope > .am-tree-list > li');
  const li = first.getBoundingClientRect();
  const rtl = getComputedStyle(first).direction === 'rtl';
  return { panel: tree.closest('.am-panel').id, left: box.left, right: box.right, bottom: box.bottom, trunkX: rtl ? li.right : li.left, trunkTop: li.top };
}))()`;

// How far the text of each line box sticks out past its panel.
const PAST_PANEL = `(() => {
  const out = [];
  const range = document.createRange();
  for (const panel of document.querySelectorAll('.am-panel')) {
    const p = panel.getBoundingClientRect();
    const walk = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!n.textContent.trim()) continue;
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) out.push({ text: n.textContent.trim().slice(0, 30), past: Math.max(r.right - p.right, p.left - r.left) });
    }
  }
  return out;
})()`;

// How far each tick label of each limits scale sticks out past its track.
const TICKS = `(() => [...document.querySelectorAll('.am-lim')].flatMap((lim) => {
  const track = lim.querySelector('.am-lim-track').getBoundingClientRect();
  return [...lim.querySelectorAll('.am-lim-ticks span')].map((s) => {
    const r = s.getBoundingClientRect();
    return { tick: s.textContent, past: Math.max(r.right - track.right, track.left - r.left) };
  });
}))()`;

before(async () => {
  if (SKIP) return;
  tmp = mkdtempSync(join(tmpdir(), 'am-block-layout-'));
  writeFileSync(join(tmp, 'square.svg'), SQUARE);
  const drafts = {
    'spacing-doc': spacing('doc'),
    'spacing-sheet': spacing('sheet'),
    'trees-en': trees('en'),
    'trees-he': trees('he'),
    'long-words': longWords,
    'limits-en': limits('en'),
    'limits-he': limits('he'),
  };
  for (const [name, text] of Object.entries(drafts)) {
    files[name] = join(tmp, `${name}.html`);
    writeFileSync(files[name], renderDoc(text, {}, {}, { baseDir: tmp }).html);
  }
  chrome = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${join(tmp, 'profile')}`,
    '--no-first-run', '--no-default-browser-check', '--mute-audio', '--hide-scrollbars',
    '--force-device-scale-factor=1', `--window-size=${DESKTOP},900`, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  cdp = await connect(await devtoolsUrl(chrome));
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  ({ sessionId: session } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }));
  await page('Page.enable');
});

after(async () => {
  cdp?.close();
  if (chrome) {
    await new Promise((r) => {
      if (chrome.exitCode !== null) return r();
      const timer = setTimeout(r, 3000);
      chrome.once('exit', () => { clearTimeout(timer); r(); });
      chrome.kill();
    });
  }
  try {
    if (tmp) rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  } catch (e) {
    // Chrome helper processes can still write to the profile after the main process exits (#74).
    console.warn(`Could not remove ${tmp}: ${e.message}`);
  }
});

test('e2e block layout: a block after a table, a figure, a callout or the header text has space before it', { skip: SKIP, timeout: 60000 }, async () => {
  const touching = [];
  for (const name of ['spacing-doc', 'spacing-sheet']) {
    for (const width of [PHONE, DESKTOP]) {
      await open(files[name], width);
      const gaps = await evaluate(GAPS);
      assert.ok(gaps.length >= 10, `${name} @${width}px: the draft has its stacked blocks (${gaps.length} pairs)`);
      touching.push(...gaps.filter((g) => g.gap < MIN_GAP).map((g) => `${name} @${width}px ${g.panel} ${g.pair}: ${g.gap.toFixed(1)}px`));
    }
  }
  assert.deepEqual(touching, [], `blocks with less than ${MIN_GAP}px between them`);
});

test('e2e block layout: the trunk of a list tree starts under its root box and touches it', { skip: SKIP, timeout: 60000 }, async () => {
  const detached = [];
  for (const name of ['trees-en', 'trees-he']) {
    for (const width of [PHONE, DESKTOP]) {
      await open(files[name], width);
      const trees = await evaluate(TREES);
      assert.equal(trees.length, 2, `${name} @${width}px: two list trees`);
      for (const t of trees) {
        const where = `${name} @${width}px ${t.panel}`;
        if (!(t.trunkX > t.left + 1 && t.trunkX < t.right - 1)) detached.push(`${where}: trunk x ${Math.round(t.trunkX)} is not under the root box (x ${Math.round(t.left)} to ${Math.round(t.right)})`);
        if (Math.abs(t.trunkTop - t.bottom) > 1) detached.push(`${where}: trunk starts at y ${Math.round(t.trunkTop)}, root box ends at y ${Math.round(t.bottom)}`);
      }
    }
  }
  assert.deepEqual(detached, [], 'list trees whose trunk does not join the root box');
});

test('e2e block layout: a word too long for its line breaks inside the panel', { skip: SKIP, timeout: 60000 }, async () => {
  const out = [];
  for (const width of [PHONE, DESKTOP]) {
    await open(files['long-words'], width);
    out.push(...(await evaluate(PAST_PANEL)).filter((t) => t.past > 1).map((t) => `@${width}px "${t.text}" ${t.past.toFixed(0)}px`));
  }
  assert.deepEqual(out, [], 'text past its panel');
});

test('e2e block layout: the end label of a limits scale stays inside the scale', { skip: SKIP, timeout: 60000 }, async () => {
  const out = [];
  for (const name of ['limits-en', 'limits-he']) {
    for (const width of [PHONE, DESKTOP]) {
      await open(files[name], width);
      const ticks = await evaluate(TICKS);
      assert.ok(ticks.length >= 4, `${name} @${width}px: the scales have their ticks`);
      out.push(...ticks.filter((t) => t.past > 1).map((t) => `${name} @${width}px ${t.tick}: ${t.past.toFixed(1)}px`));
    }
  }
  assert.deepEqual(out, [], 'tick labels past the end of the scale');
});

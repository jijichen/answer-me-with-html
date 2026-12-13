// Browser seam for a page inside another app: a small stub host frames the page and speaks the messages of docs/host-reply.md.
// Needs Chrome, so it runs only with AM_E2E=1 like test/reply-browser.test.js.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, devtoolsUrl, findChrome } from '../src/video/export.js';
import en from '../src/languages/en.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CHROME = findChrome();
const SKIP = process.env.AM_E2E !== '1'
  ? 'set AM_E2E=1 to run the browser host tests'
  : !CHROME ? 'no Chrome found (set AM_CHROME)' : typeof WebSocket === 'undefined' ? 'needs Node 22 (built-in WebSocket)' : false;

const DRAFT = `---
title: Cache for the session store
lang: en
---
## A The cache keeps sessions
One.
`;

// ?accept=<label> accepts replies; ?ok=1 confirms them. The frame has no sandbox here, so the test can press the page's buttons.
const HOST = `<!DOCTYPE html><script>
  const q = new URLSearchParams(location.search);
  window.got = [];
  addEventListener('message', (e) => {
    if (e.source !== document.querySelector('iframe').contentWindow) return;
    got.push(e.data);
    if (e.data.type === 'am:ready' && q.has('accept')) e.source.postMessage({ type: 'am:accept-reply', label: q.get('accept') }, '*');
    if (e.data.type === 'am:reply') e.source.postMessage({ type: 'am:result', id: e.data.id, ok: q.has('ok') }, '*');
  });
</script><iframe src="/page.html" width="900" height="700" allow="clipboard-write"></iframe>`;

let tmp;
let server;
let base;
let chrome;
let cdp;
let session;

const send = (method, params) => cdp.send(method, params, session);
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(`page script error: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result.value;
};
const open = async (path) => {
  const loaded = cdp.once('Page.loadEventFired');
  await send('Page.navigate', { url: base + path });
  await loaded;
};
const until = async (expression, message) => {
  for (let i = 0; i < 60; i += 1) {
    if (await evaluate(expression)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`${message}; messages: ${JSON.stringify(await evaluate('window.got ?? null'))}`);
};
const PAGE = "document.querySelector('iframe').contentDocument";
const BUTTON = `${PAGE}.querySelector('.am-reply-bar .am-btn--reply')`;
const comment = (text, doc = PAGE) => evaluate(`(() => {
  const box = ${doc}.querySelector('.am-comment textarea');
  box.value = ${JSON.stringify(text)};
  box.dispatchEvent(new Event('input', { bubbles: true }));
})()`);

before(async () => {
  if (SKIP) return;
  tmp = mkdtempSync(join(tmpdir(), 'am-host-'));
  writeFileSync(join(tmp, 'd.md'), DRAFT);
  execFileSync(process.execPath, [join(ROOT, 'bin/am.js'), 'render', join(tmp, 'd.md'), '-o', join(tmp, 'page.html'), '--no-open'], {
    env: { ...process.env, AM_NO_UPDATE_CHECK: '1', AM_HOME: join(tmp, 'home') }, stdio: 'pipe',
  });
  server = createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(req.url.startsWith('/page.html') ? readFileSync(join(tmp, 'page.html')) : HOST);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${join(tmp, 'profile')}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  cdp = await connect(await devtoolsUrl(chrome));
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  ({ sessionId: session } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }));
  await send('Page.enable');
});

// Comments stay in localStorage, and every test shares the origin.
beforeEach(async () => {
  if (SKIP) return;
  await open('/page.html');
  await evaluate('localStorage.clear()');
});

after(async () => {
  cdp?.close();
  server?.closeAllConnections();
  server?.close();
  if (chrome && chrome.exitCode === null) {
    await new Promise((r) => {
      const timer = setTimeout(r, 3000);
      chrome.once('exit', () => { clearTimeout(timer); r(); });
      chrome.kill();
    });
  }
  if (tmp) rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
});

test('host reply: the reader sends the reply to a host that accepts it', { skip: SKIP }, async () => {
  await open('/?accept=Send+to+Max&ok=1');
  await until(`${BUTTON}.textContent === 'Send to Max'`, 'the button takes the label of the host');
  assert.deepEqual(await evaluate('got'), [{ type: 'am:ready', version: 1 }], 'nothing but ready before the reader sends');
  await comment('Use Redis');
  await evaluate(`${BUTTON}.click()`);
  await until(`${BUTTON}.textContent === ${JSON.stringify(en.ui.reply.sent)}`, 'the button says the reply was sent');
  const reply = await evaluate('got[1]');
  assert.equal(reply.type, 'am:reply');
  assert.equal(reply.title, 'Cache for the session store');
  assert.match(reply.markdown, /^# Re: Cache for the session store/);
  assert.match(reply.markdown, /> Use Redis/);
  await until(`${BUTTON}.textContent === 'Send to Max'`, 'the label comes back');
});

test('host reply: the Reply sheet sends too, and an empty label falls back to Send', { skip: SKIP }, async () => {
  await open('/?accept=&ok=1');
  await until(`${BUTTON}.textContent === ${JSON.stringify(en.ui.reply.send)}`, 'the generic label');
  await comment('From the sheet');
  await evaluate(`${PAGE}.querySelector('[data-am="reply"]').click()`);
  assert.equal(await evaluate(`${PAGE}.querySelector('.am-reply-head span').textContent`), en.ui.reply.sendHint);
  await evaluate(`${PAGE}.querySelector('.am-reply [data-act="copy"]').click()`);
  await until("got.some((m) => m.type === 'am:reply' && m.markdown.includes('From the sheet'))", 'the host has the reply');
});

test('host reply: a reply the host did not take is copied, and the button says so', { skip: SKIP }, async () => {
  await open('/?accept=Send+to+Max');
  await until(`${BUTTON}.textContent === 'Send to Max'`, 'the host accepts');
  await evaluate(`(() => {
    const w = document.querySelector('iframe').contentWindow;
    Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async (s) => { window.copied = s; } } });
  })()`);
  await comment('Keep me');
  await evaluate(`${BUTTON}.click()`);
  await until(`${BUTTON}.textContent === ${JSON.stringify(en.ui.reply.notSent)}`, 'the button says it copied instead');
  assert.match(await evaluate('window.copied'), /> Keep me/);
  assert.equal(await evaluate(`${BUTTON}.disabled`), false);
});

test('host reply: without a host that accepts, the page copies as always', { skip: SKIP }, async () => {
  await open('/');
  await until("got.some((m) => m.type === 'am:ready')", 'the page offers');
  assert.equal(await evaluate(`${BUTTON}.textContent`), en.ui.reply.copy);
  await open('/page.html');
  assert.equal(await evaluate(`document.querySelector('.am-reply-bar .am-btn--reply').textContent`), en.ui.reply.copy);
});

test('host reply: the page ignores an accept message that does not come from its parent', { skip: SKIP }, async () => {
  await open('/');
  await until("got.some((m) => m.type === 'am:ready')", 'the page runs');
  await evaluate(`(() => {
    const w = document.querySelector('iframe').contentWindow;
    w.dispatchEvent(new w.MessageEvent('message', { data: { type: 'am:accept-reply', label: 'Spoof' }, source: w }));
  })()`);
  assert.equal(await evaluate(`${BUTTON}.textContent`), en.ui.reply.copy);
});

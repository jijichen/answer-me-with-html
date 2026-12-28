// scripts/upstream-sync.mjs on a small repository with an upstream, a fork and a generated bundle: what it publishes and what it holds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const SCRIPT = resolve('scripts/upstream-sync.mjs');
const BUNDLE = 'skills/answer-me-with-html/scripts/am.mjs';
const SKIP = process.platform === 'win32' ? 'the sync runs on Linux and macOS' : false;
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GITHUB_STEP_SUMMARY: '', NODE_TEST_CONTEXT: undefined };
for (const who of ['AUTHOR', 'COMMITTER']) Object.assign(ENV, { [`GIT_${who}_NAME`]: 'Test', [`GIT_${who}_EMAIL`]: 'test@example.com' });

const body = (first, last) => `${first}\n${'// same\n'.repeat(8)}${last}\n`;

// An upstream, a fork cloned from it, and one commit of the fork on integration that changes src/a.js and the bundle.
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'am-sync-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [upstream, origin, work] = ['upstream', 'origin.git', 'work'].map((d) => join(dir, d));
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8', stdio: 'pipe' }).trim();
  const commit = (cwd, message, files) => {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(cwd, name)), { recursive: true });
      writeFileSync(join(cwd, name), text);
    }
    execFileSync('node', ['build.mjs'], { cwd });
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-qm', message);
    return git(cwd, 'rev-parse', 'HEAD');
  };
  mkdirSync(upstream);
  git(upstream, 'init', '-q', '-b', 'main');
  commit2(upstream);
  git(dir, 'clone', '-q', '--bare', upstream, origin);
  git(dir, 'clone', '-q', origin, work);
  git(work, 'checkout', '-q', '-b', 'integration');
  commit(work, 'feat: ours', { 'src/a.js': body('// ours', '// end') });
  git(work, 'push', '-q', 'origin', 'integration');

  function commit2(cwd) {
    mkdirSync(join(cwd, dirname(BUNDLE)), { recursive: true });
    commit(cwd, 'init', {
      'package.json': '{ "name": "toy", "version": "1.0.0", "type": "module", "scripts": { "build": "node build.mjs", "test": "node --test test/unit.test.js" } }\n',
      'package-lock.json': '{ "name": "toy", "version": "1.0.0", "lockfileVersion": 3, "packages": { "": { "name": "toy", "version": "1.0.0" } } }\n',
      'build.mjs': `import { readFileSync as r, writeFileSync as w } from 'node:fs';\nw('${BUNDLE}', r('src/a.js', 'utf8') + r('src/b.js', 'utf8'));\n`,
      '.gitattributes': `${BUNDLE} merge=binary\n`,
      '.gitignore': 'node_modules\n',
      'src/a.js': body('// start', '// end'),
      'src/b.js': '// b\n',
      'test/unit.test.js': "import { test } from 'node:test';\ntest('ok', () => {});\n",
      'test/toy-browser.test.js': "import { test } from 'node:test';\ntest('ok', () => {});\n",
      'test/page-export.test.js': "import { test } from 'node:test';\ntest('ok', () => {});\n",
    });
  }
  const sync = (...args) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: work, env: { ...ENV, UPSTREAM_URL: upstream }, encoding: 'utf8' });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const at = (ref) => git(origin, 'rev-parse', ref);
  const show = (ref, file) => git(origin, 'show', `${ref}:${file}`);
  return { upstream, work, git, commit, sync, at, show, branches: () => git(origin, 'branch', '--format=%(refname:short)').split('\n') };
}

test('upstream sync: a change upstream made elsewhere is published, the bundle is rebuilt and the old branch is kept', { skip: SKIP }, (t) => {
  const s = setup(t);
  const old = s.at('integration');
  const tip = s.commit(s.upstream, 'feat: theirs', { 'src/b.js': '// b2\n' });
  const r = s.sync('--push');
  assert.equal(r.code, 0, r.out);
  assert.equal(s.at('main'), tip);
  assert.equal(s.at('integration~1'), tip);
  assert.equal(s.show('integration', BUNDLE), `${body('// ours', '// end')}// b2`);
  assert.equal(s.at(`backup/integration-${old.slice(0, 10)}`), old);
  assert.match(s.sync('--push').out, /already on upstream/);
});

test('upstream sync: nothing is pushed without --push', { skip: SKIP }, (t) => {
  const s = setup(t);
  const before = [s.at('main'), s.at('integration')];
  s.commit(s.upstream, 'feat: theirs', { 'src/b.js': '// b2\n' });
  assert.equal(s.sync().code, 0);
  assert.deepEqual([s.at('main'), s.at('integration')], before);
  assert.deepEqual(s.branches(), ['integration', 'main']);
});

test('upstream sync: a clean replay is held when both sides changed one source file, until that upstream commit is approved', { skip: SKIP }, (t) => {
  const s = setup(t);
  const old = s.at('integration');
  const tip = s.commit(s.upstream, 'feat: theirs', { 'src/a.js': body('// start', '// theirs') });
  const held = s.sync('--push');
  assert.equal(held.code, 2, held.out);
  assert.match(held.out, /`src\/a\.js`[^]*upstream: \w+ feat: theirs[^]*ours: \w+ feat: ours/);
  assert.equal(s.at('main'), tip);
  assert.equal(s.at('integration'), old);
  assert.equal(s.at('sync/candidate~1'), tip);
  // Upstream moves on after the review: only the approved commit is published.
  s.commit(s.upstream, 'feat: later', { 'src/a.js': body('// start', '// later') });
  const done = s.sync('--push', '--approve', tip);
  assert.equal(done.code, 0, done.out);
  assert.equal(s.at('integration~1'), tip);
  assert.equal(s.show('integration', 'src/a.js'), body('// ours', '// theirs').trim());
});

test('upstream sync: a conflict in a source file is held, and --continue goes on after a person resolved it', { skip: SKIP }, (t) => {
  const s = setup(t);
  const old = s.at('integration');
  s.commit(s.upstream, 'feat: theirs', { 'src/a.js': body('// theirs', '// end') });
  const held = s.sync('--push');
  assert.equal(held.code, 2, held.out);
  assert.match(held.out, /conflict in "\w+ feat: ours"[^]*`src\/a\.js`[^]*feat: theirs/);
  assert.equal(s.at('integration'), old);
  const tree = join(s.work, '.git', 'upstream-sync');
  writeFileSync(join(tree, 'src/a.js'), body('// both', '// end'));
  s.git(tree, 'add', 'src/a.js');
  const done = s.sync('--continue');
  assert.match(done.out, /1 commits replayed as 1[^]*Tests: passed/);
  assert.equal(readFileSync(join(tree, BUNDLE), 'utf8'), `${body('// both', '// end')}// b\n`);
});

test('upstream sync: a failed test holds the result, also when it is approved', { skip: SKIP }, (t) => {
  const s = setup(t);
  const old = s.at('integration');
  const tip = s.commit(s.upstream, 'test: theirs', { 'test/unit.test.js': "throw new Error('broken');\n" });
  assert.equal(s.sync('--push', '--approve', tip).code, 2);
  assert.equal(s.at('integration'), old);
});

test('upstream sync: commits on main and merge commits on integration stop the run before anything is replayed', { skip: SKIP }, (t) => {
  const s = setup(t);
  s.commit(s.upstream, 'feat: theirs', { 'src/b.js': '// b2\n' });
  s.git(s.work, 'fetch', '-q', s.upstream, 'main');
  s.git(s.work, 'checkout', '-q', '-b', 'side', 'origin/main');
  s.commit(s.work, 'feat: side', { 'notes.txt': 'x\n' });
  s.git(s.work, 'checkout', '-q', 'integration');
  s.git(s.work, 'merge', '-q', '--no-ff', '--no-edit', 'side');
  s.git(s.work, 'push', '-q', 'origin', 'integration');
  const merged = s.sync('--push');
  assert.equal(merged.code, 1);
  assert.match(merged.out, /has merge commits/);

  s.git(s.work, 'push', '-q', '--force', 'origin', 'side:main');
  const own = s.sync('--push');
  assert.equal(own.code, 1);
  assert.match(own.out, /main has commits that upstream does not have/);
});

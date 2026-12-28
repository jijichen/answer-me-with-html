#!/usr/bin/env node
// Rebase this fork on its upstream: main becomes a copy of upstream main, then the commits of integration are replayed on top.
//   node scripts/upstream-sync.mjs                 replay and check in .git/upstream-sync, push nothing
//   node scripts/upstream-sync.mjs --continue      go on after you resolved a conflict there
//   node scripts/upstream-sync.mjs --push          also push main, and integration when nothing holds it
//   --approve <sha>   replay onto this upstream commit, and publish although both sides changed the same source files
//   --no-test         skip the tests (never publishes)
// Exit codes: 0 done or nothing to do, 1 error, 2 held for a person (a conflict, a failed test or shared source files).
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const UPSTREAM = process.env.UPSTREAM_URL || 'https://github.com/QingYunA/answer-me-with-html.git';
const [MAIN, STACK, CANDIDATE] = ['main', 'integration', 'sync/candidate'];
const BUNDLE = 'skills/answer-me-with-html/scripts/am.mjs';

const { values: opts } = parseArgs({ options: {
  push: { type: 'boolean' }, continue: { type: 'boolean' }, approve: { type: 'string' }, 'no-test': { type: 'boolean' },
} });

const run = (cmd, args, { cwd, env, show } = {}) => {
  const r = spawnSync(cmd, args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 1 << 28, stdio: show ? 'inherit' : 'pipe', shell: process.platform === 'win32' && cmd === 'npm' });
  if (r.error) throw r.error;
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
};
const must = (r, what) => {
  if (!r.ok) throw new Error(`${what} failed\n${r.err || r.out}`);
  return r.out;
};
const git = (...args) => must(run('git', args), `git ${args[0]}`);
const lines = (text) => text.split('\n').filter(Boolean);

const report = (text) => {
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
};
const hold = (text) => {
  report(text);
  process.exit(2);
};

const tree = resolve(git('rev-parse', '--git-common-dir'), 'upstream-sync');
const state = join(resolve(git('rev-parse', '--git-common-dir')), 'upstream-sync.json');
const inTree = (...args) => run('git', args, { cwd: tree, env: { GIT_EDITOR: 'true' } });
const treeOut = (...args) => must(inTree(...args), `git ${args[0]}`);

function start() {
  git('fetch', '--no-tags', UPSTREAM, `+refs/heads/main:refs/remotes/upstream/${MAIN}`);
  git('fetch', '--no-tags', 'origin', `+refs/heads/${MAIN}:refs/remotes/origin/${MAIN}`, `+refs/heads/${STACK}:refs/remotes/origin/${STACK}`);
  const onto = git('rev-parse', '--verify', `${opts.approve ?? `upstream/${MAIN}`}^{commit}`);
  if (!run('git', ['merge-base', '--is-ancestor', onto, `upstream/${MAIN}`]).ok) throw new Error(`${onto} is not a commit of upstream ${MAIN}`);
  const stack = git('rev-parse', `origin/${STACK}`);
  const main = git('rev-parse', `origin/${MAIN}`);
  if (!run('git', ['merge-base', '--is-ancestor', main, `upstream/${MAIN}`]).ok) throw new Error(`${MAIN} has commits that upstream does not have. ${MAIN} must stay a copy of upstream; move them to ${STACK}.`);

  const behind = Number(git('rev-list', '--count', `${main}..${onto}`));
  if (behind && opts.push) git('push', 'origin', `${onto}:refs/heads/${MAIN}`);
  report(`## Upstream sync\n\n${MAIN}: ${behind ? `${behind} new upstream commits${opts.push ? ', pushed' : ' (not pushed)'}` : 'up to date'}`);

  const base = git('merge-base', stack, onto);
  if (base === onto) {
    report(`${STACK}: already on upstream ${onto.slice(0, 7)}`);
    process.exit(0);
  }
  // A rebase drops merge commits and the conflict resolutions in them, so a stack with one cannot be replayed safely.
  if (git('rev-list', '--merges', `${base}..${stack}`)) throw new Error(`${STACK} has merge commits since ${base.slice(0, 7)}. Replaying them would lose their conflict resolutions; linearize the branch first.`);

  if (existsSync(tree)) git('worktree', 'remove', '--force', tree);
  git('worktree', 'prune');
  git('worktree', 'add', '--detach', tree, stack);
  const job = { onto, stack, base };
  writeFileSync(state, JSON.stringify(job));
  inTree('-c', 'merge.conflictStyle=diff3', 'rebase', '--onto', onto, base);
  return job;
}

const rebasing = () => existsSync(treeOut('rev-parse', '--git-path', 'rebase-merge'));
const install = () => must(run('npm', ['ci', '--no-audit', '--no-fund'], { cwd: tree }), 'npm ci');
const build = () => must(run('npm', ['run', '-s', 'build'], { cwd: tree }), 'npm run build');

// The bundle is generated, so a conflict in it alone is settled by a rebuild. Any other conflict needs a person.
function replay({ onto, base }) {
  install();
  while (rebasing()) {
    const open = lines(treeOut('diff', '--name-only', '--diff-filter=U'));
    const sources = open.filter((f) => f !== BUNDLE);
    if (sources.length) {
      const touched = lines(git('log', '--format=- %h %s', `${base}..${onto}`, '--', ...sources));
      hold([
        `\n### Held: conflict in "${treeOut('log', '-1', '--format=%h %s', 'REBASE_HEAD')}"\n`,
        ...sources.map((f) => `- \`${f}\``),
        '\nUpstream commits that changed these files:\n', ...touched,
        `\n${STACK} is unchanged. Decide first whether upstream now solves the same problem: if it does, drop the commit (\`git rebase --skip\`) instead of keeping both.`,
        `Run \`node scripts/upstream-sync.mjs\` locally, resolve in \`${tree}\`, \`git add\` the files, then run it again with \`--continue\`.`,
      ].join('\n'));
    }
    build();
    treeOut('add', BUNDLE);
    const before = treeOut('rev-parse', 'REBASE_HEAD');
    const next = inTree('rebase', '--continue');
    if (!next.ok && rebasing() && treeOut('rev-parse', 'REBASE_HEAD') === before) throw new Error(`git rebase --continue failed\n${next.err}`);
  }
  build();
  if (treeOut('status', '--porcelain', '--', BUNDLE)) treeOut('commit', '-m', 'build: rebuild the bundle after the upstream sync', '--', BUNDLE);
  if (treeOut('status', '--porcelain')) throw new Error(`${tree} has uncommitted changes`);
}

// Source files that both sides changed. Git can merge them cleanly and the two changes can still contradict each other.
function sharedSources({ onto, stack, base }) {
  const changed = (to) => lines(git('diff', '--name-only', base, to, '--', 'src', 'skills', `:!${BUNDLE}`, ':!src/languages'));
  const theirs = new Set(changed(onto));
  return changed(stack).filter((f) => theirs.has(f)).map((file) => ({
    file,
    upstream: lines(git('log', '--format=%h %s', `${base}..${onto}`, '--', file)),
    ours: lines(git('log', '--format=%h %s', `${base}..${stack}`, '--', file)),
  }));
}

function test() {
  const all = run('npm', ['test'], { cwd: tree, show: true }).ok;
  // Named one by one: Node 20 does not expand a pattern after --test.
  const files = readdirSync(join(tree, 'test')).filter((f) => f.endsWith('-browser.test.js') || f === 'page-export.test.js').map((f) => join('test', f));
  const browser = run(process.execPath, ['--test', '--test-timeout=300000', ...files], { cwd: tree, env: { AM_E2E: '1' }, show: true }).ok;
  return [all || 'npm test', browser || 'browser tests'].filter((x) => x !== true);
}

function finish(job) {
  const tip = treeOut('rev-parse', 'HEAD');
  const count = (range) => Number(git('rev-list', '--count', range));
  report(`${STACK}: ${count(`${job.base}..${job.stack}`)} commits replayed as ${count(`${job.onto}..${tip}`)} on upstream ${job.onto.slice(0, 7)}`);
  const shared = sharedSources(job);
  if (shared.length) {
    report(`\n### Source files changed on both sides\n\nCheck that the two changes still agree.\n`);
    for (const s of shared) report([`- \`${s.file}\``, ...s.upstream.map((c) => `  - upstream: ${c}`), ...s.ours.map((c) => `  - ours: ${c}`)].join('\n'));
  }
  const failed = opts['no-test'] ? ['tests not run'] : test();
  report(failed.length ? `\nTests: failed (${failed.join(', ')})` : '\nTests: passed');

  const held = failed.length || (shared.length && !opts.approve);
  if (!opts.push) {
    report(`\nNothing pushed. The result is in \`${tree}\`.`);
    process.exit(held ? 2 : 0);
  }
  if (held) {
    git('push', '--force', 'origin', `${tip}:refs/heads/${CANDIDATE}`);
    hold(`\n### Held for review\n\nThe replayed branch is \`${CANDIDATE}\`; ${STACK} is unchanged.${failed.length ? '' : ` When it is right, run this workflow again with approve = \`${job.onto}\`.`}`);
  }
  const backup = `backup/${STACK}-${job.stack.slice(0, 10)}`;
  git('push', 'origin', `${job.stack}:refs/heads/${backup}`);
  git('push', `--force-with-lease=refs/heads/${STACK}:${job.stack}`, 'origin', `${tip}:refs/heads/${STACK}`);
  report(`\nPublished ${STACK} at ${tip.slice(0, 7)}. The old branch is kept as \`${backup}\`.`);
}

try {
  let job;
  if (opts.continue) {
    job = JSON.parse(readFileSync(state, 'utf8'));
    if (rebasing() && !lines(treeOut('diff', '--name-only', '--diff-filter=U')).filter((f) => f !== BUNDLE).length) {
      // The person resolved the sources; the loop rebuilds the bundle and continues.
      treeOut('add', '-u');
    }
  } else job = start();
  replay(job);
  finish(job);
} catch (e) {
  report(`\nError: ${e.message}`);
  process.exit(1);
}

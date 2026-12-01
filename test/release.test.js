// scripts/release.sh against a throwaway git repo and a fake clasp: it must push only a
// clean checkout of a release tag on origin/main, and record which commit it pushed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync, spawnSync} = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'release.sh');
const GIT_ENV = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.test',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.test',
};

function setup({claspMajor = 3} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-release-'));
  const repo = path.join(root, 'repo');
  const origin = path.join(root, 'origin.git');
  const log = path.join(root, 'clasp.log');
  const git = (...args) => execFileSync('git', args, {cwd: repo, env: {...process.env, ...GIT_ENV}, stdio: 'pipe'}).toString().trim();
  fs.mkdirSync(path.join(repo, 'src'), {recursive: true});
  fs.mkdirSync(path.join(repo, 'scripts'));
  fs.copyFileSync(SCRIPT, path.join(repo, 'scripts', 'release.sh'));
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({name: 'x', version: '1.2.3'}));
  fs.writeFileSync(path.join(repo, 'src', 'Code.js'), 'var x = 1;\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), '.clasp.json\nsrc/*.local.js\n');
  fs.writeFileSync(path.join(repo, '.clasp.json'), JSON.stringify({scriptId: 'fake-script', rootDir: 'src'}));
  execFileSync('git', ['init', '-q', '--bare', origin]);
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  git('remote', 'add', 'origin', origin);
  git('push', '-q', 'origin', 'main');
  git('tag', '-a', 'v1.2.3', '-m', 'v1.2.3');
  git('switch', '-q', '--detach', 'v1.2.3');
  // A fake clasp that records its arguments and what it would upload.
  const clasp = path.join(root, 'clasp');
  fs.writeFileSync(
    clasp,
    `#!/usr/bin/env bash
if [ "$1" = "--version" ]; then echo "${claspMajor}.0.0"; exit 0; fi
echo "$* | rootDir=$(node -p "require('./.clasp.json').rootDir") | scriptId=$(node -p "require('./.clasp.json').scriptId")" >> "${log}"
if [ "$1" = "push" ]; then ls src >> "${log}"; cat src/Build.js >> "${log}"; fi
`
  );
  fs.chmodSync(clasp, 0o755);
  const run = () => spawnSync('bash', ['scripts/release.sh'], {cwd: repo, env: {...process.env, CLASP: clasp}, encoding: 'utf8'});
  const read = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '');
  return {repo, git, run, read};
}

test('release: pushes a clean tag checkout and records the tag and commit', () => {
  const r = setup();
  const sha = r.git('rev-parse', 'HEAD');
  const res = r.run();
  assert.strictEqual(res.status, 0, res.stderr);
  const log = r.read();
  assert.match(log, /^push \| rootDir=src \| scriptId=fake-script$/m);
  assert.match(log, /^Build\.js$/m);
  assert.match(log, /^Code\.js$/m);
  assert.ok(log.includes(`var GN_BUILD_ = {version: 'v1.2.3', commit: '${sha}'};`), log);
  assert.ok(log.includes(`create-version v1.2.3 ${sha}`), log);
  assert.strictEqual(r.git('status', '--porcelain', '--ignored', '--', 'src'), '', 'nothing written to src/');
});

test('release: clasp 2 records the version with "version"', () => {
  const r = setup({claspMajor: 2});
  const res = r.run();
  assert.strictEqual(res.status, 0, res.stderr);
  assert.match(r.read(), /^version v1\.2\.3 [0-9a-f]{40} /m);
});

test('release: refuses a checkout that is not a release tag', () => {
  const r = setup();
  r.git('switch', '-q', 'main');
  fs.writeFileSync(path.join(r.repo, 'src', 'Code.js'), 'var x = 2;\n');
  r.git('commit', '-q', '-am', 'later');
  const res = r.run();
  assert.notStrictEqual(res.status, 0);
  assert.match(res.stderr, /not a tag/);
  assert.strictEqual(r.read(), '');
});

test('release: refuses a tag that does not match package.json', () => {
  const r = setup();
  r.git('switch', '-q', 'main');
  r.git('tag', '-a', 'v9.9.9', '-m', 'v9.9.9');
  r.git('switch', '-q', '--detach', 'v9.9.9');
  // v1.2.3 points at the same commit; describe must report the mismatching one.
  r.git('tag', '-d', 'v1.2.3');
  const res = r.run();
  assert.notStrictEqual(res.status, 0);
  assert.match(res.stderr, /does not match package\.json/);
  assert.strictEqual(r.read(), '');
});

test('release: refuses local files in src/, even ignored ones', () => {
  const r = setup();
  fs.writeFileSync(path.join(r.repo, 'src', 'Config.local.js'), 'var GN_LOCAL_ENVIRONMENTS_ = {};\n');
  const res = r.run();
  assert.notStrictEqual(res.status, 0);
  assert.match(res.stderr, /src\/ has local/);
  assert.strictEqual(r.read(), '');
});

test('release: refuses uncommitted changes', () => {
  const r = setup();
  fs.writeFileSync(path.join(r.repo, 'package.json'), JSON.stringify({name: 'x', version: '1.2.3', extra: 1}));
  const res = r.run();
  assert.notStrictEqual(res.status, 0);
  assert.match(res.stderr, /not clean/);
  assert.strictEqual(r.read(), '');
});

test('release: refuses a tag that is not on origin/main', () => {
  const r = setup();
  r.git('switch', '-q', '-c', 'side');
  fs.writeFileSync(path.join(r.repo, 'src', 'Code.js'), 'var x = 3;\n');
  r.git('commit', '-q', '-am', 'unreviewed');
  r.git('tag', '-d', 'v1.2.3');
  r.git('tag', '-a', 'v1.2.3', '-m', 'v1.2.3');
  r.git('switch', '-q', '--detach', 'v1.2.3');
  const res = r.run();
  assert.notStrictEqual(res.status, 0);
  assert.match(res.stderr, /not on origin\/main/);
  assert.strictEqual(r.read(), '');
});

// scripts/release.sh against a throwaway git repo and a fake clasp: it must push only the
// tagged commit's own files for a published, annotated release tag on origin/main, and
// record which commit it pushed.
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

function setup({claspVersion = '3.0.6', failOn = '', silentPush = false} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-release-'));
  const repo = path.join(root, 'repo');
  const origin = path.join(root, 'origin.git');
  const log = path.join(root, 'clasp.log');
  const remote = path.join(root, 'remote'); // what the fake Apps Script project holds
  fs.mkdirSync(remote);
  fs.writeFileSync(path.join(remote, 'Old.js'), 'var old = 1;\n');
  const git = (...args) =>
    execFileSync('git', args, {cwd: repo, env: {...process.env, ...GIT_ENV}, stdio: 'pipe'}).toString().trim();
  fs.mkdirSync(path.join(repo, 'src'), {recursive: true});
  fs.mkdirSync(path.join(repo, 'scripts'));
  fs.copyFileSync(SCRIPT, path.join(repo, 'scripts', 'release.sh'));
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({name: 'x', version: '1.2.3'}));
  fs.writeFileSync(path.join(repo, 'src', 'Code.js'), 'var x = 1;\n');
  fs.writeFileSync(path.join(repo, 'src', 'appsscript.json'), '{"runtimeVersion": "V8"}\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), '.clasp.json\nsrc/*.local.js\n');
  fs.writeFileSync(
    path.join(repo, '.clasp.json'),
    JSON.stringify({scriptId: 'fake-script', rootDir: 'elsewhere', filePushOrder: ['src/Code.js'], scriptExtensions: ['.txt']})
  );
  execFileSync('git', ['init', '-q', '--bare', origin]);
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  git('remote', 'add', 'origin', origin);
  git('push', '-q', 'origin', 'main');
  git('tag', '-a', 'v1.2.3', '-m', 'v1.2.3');
  git('push', '-q', 'origin', 'v1.2.3');
  git('switch', '-q', '--detach', 'v1.2.3');
  // A fake clasp: one "argv:" line per argument, then what a push would upload.
  const clasp = path.join(root, 'clasp');
  fs.writeFileSync(
    clasp,
    `#!/usr/bin/env bash
if [ "$1" = "--version" ]; then echo "${claspVersion}"; exit 0; fi
echo "call" >> "${log}"
for a in "$@"; do echo "argv:$a" >> "${log}"; done
echo "config:$(cat .clasp.json | tr -d ' \\n')" >> "${log}"
if [ "$1" = "push" ]; then (cd src && find . -type f | sort) >> "${log}"; (cd src && find . -type f | sort | xargs cat) >> "${log}"; fi
[ "$1" = "${failOn}" ] && exit 1
if [ "$1" = "push" ] && [ "${silentPush ? 1 : 0}" = 0 ]; then rm -rf "${remote}" && cp -R src "${remote}"; fi
if [ "$1" = "pull" ]; then mkdir -p src && cp -R "${remote}/." src/; fi
exit 0
`
  );
  fs.chmodSync(clasp, 0o755);
  const run = () => spawnSync('bash', ['scripts/release.sh'], {cwd: repo, env: {...process.env, CLASP: clasp}, encoding: 'utf8'});
  const read = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '');
  const retag = () => {
    git('tag', '-d', 'v1.2.3');
    git('push', '-q', 'origin', ':refs/tags/v1.2.3');
  };
  return {root, repo, git, run, read, retag};
}

const refused = (r, res, pattern) => {
  assert.notStrictEqual(res.status, 0, 'should refuse');
  assert.match(res.stderr, pattern);
  assert.strictEqual(r.read(), '', 'clasp never called');
};

test('release: pushes the tagged commit and records the tag and commit', () => {
  const r = setup();
  const sha = r.git('rev-parse', 'HEAD');
  const res = r.run();
  assert.strictEqual(res.status, 0, res.stderr);
  const log = r.read();
  const calls = log.split('call\n').slice(1);
  assert.strictEqual(calls.length, 3);
  assert.match(calls[1], /^argv:pull\n/);
  // push --force, with a .clasp.json reduced to the target project.
  assert.match(calls[0], /^argv:push\nargv:--force\nconfig:\{"scriptId":"fake-script","rootDir":"src"\}\n/);
  assert.match(calls[0], /^\.\/Build\.js\n\.\/Code\.js\n\.\/appsscript\.json\n/m);
  assert.ok(calls[0].includes(`var GN_BUILD_ = {version: 'v1.2.3', commit: '${sha}'};`), calls[0]);
  // The description is one argument.
  assert.match(calls[2], new RegExp(`^argv:create-version\\nargv:v1\\.2\\.3 ${sha}\\n`));
  assert.strictEqual(r.git('status', '--porcelain', '--ignored', '--', 'src'), '', 'nothing written to src/');
});

test('release: clasp 2 records the version with "version"', () => {
  const r = setup({claspVersion: '2.4.2'});
  const res = r.run();
  assert.strictEqual(res.status, 0, res.stderr);
  assert.match(r.read(), /^argv:version\nargv:v1\.2\.3 [0-9a-f]{40}$/m);
});

test('release: an unsupported clasp is refused before anything is pushed', () => {
  const r = setup({claspVersion: '4.0.0'});
  refused(r, r.run(), /unsupported clasp version/);
});

test('release: a failed push records nothing', () => {
  const r = setup({failOn: 'push'});
  const res = r.run();
  assert.notStrictEqual(res.status, 0);
  assert.match(res.stderr, /clasp push failed/);
  assert.ok(!/create-version/.test(r.read()));
});

test('release: a failed version record says the push went through', () => {
  const r = setup({failOn: 'create-version'});
  const res = r.run();
  assert.notStrictEqual(res.status, 0);
  assert.match(res.stderr, /pushed v1\.2\.3 .*recording the version failed/);
});

test('release: refuses a checkout that is not the release tag', () => {
  const r = setup();
  r.git('switch', '-q', 'main');
  fs.writeFileSync(path.join(r.repo, 'src', 'Code.js'), 'var x = 2;\n');
  r.git('commit', '-q', '-am', 'later');
  refused(r, r.run(), /HEAD is not v1\.2\.3/);
});

test('release: refuses when package.json names a version that has no tag', () => {
  const r = setup();
  r.git('switch', '-q', 'main');
  fs.writeFileSync(path.join(r.repo, 'package.json'), JSON.stringify({name: 'x', version: '9.9.9'}));
  r.git('commit', '-q', '-am', 'bump');
  r.git('push', '-q', 'origin', 'main');
  refused(r, r.run(), /tag v9\.9\.9 \(package\.json\) does not exist/);
});

test('release: refuses a lightweight tag', () => {
  const r = setup();
  r.retag();
  r.git('tag', 'v1.2.3');
  r.git('push', '-q', 'origin', 'v1.2.3');
  refused(r, r.run(), /lightweight tag/);
});

test('release: refuses a tag that is not published on origin', () => {
  const r = setup();
  r.retag();
  r.git('tag', '-a', 'v1.2.3', '-m', 'v1.2.3');
  refused(r, r.run(), /not published on origin/);
});

test('release: refuses local files in src/, even ignored ones', () => {
  const r = setup();
  fs.writeFileSync(path.join(r.repo, 'src', 'Config.local.js'), 'var GN_LOCAL_ENVIRONMENTS_ = {};\n');
  refused(r, r.run(), /src\/ has local/);
});

test('release: refuses uncommitted changes', () => {
  const r = setup();
  fs.writeFileSync(path.join(r.repo, 'package.json'), JSON.stringify({name: 'x', version: '1.2.3', extra: 1}));
  refused(r, r.run(), /not clean/);
});

test('release: refuses a tag that is not on origin/main', () => {
  const r = setup();
  r.retag();
  r.git('switch', '-q', '-c', 'side', 'main');
  fs.writeFileSync(path.join(r.repo, 'src', 'Code.js'), 'var x = 3;\n');
  r.git('commit', '-q', '-am', 'unreviewed');
  r.git('tag', '-a', 'v1.2.3', '-m', 'v1.2.3');
  r.git('push', '-q', 'origin', 'v1.2.3');
  r.git('switch', '-q', '--detach', 'v1.2.3');
  refused(r, r.run(), /not on origin\/main/);
});

test('release: refuses a symlink in src/ and leaves its target alone', () => {
  const r = setup();
  const outside = path.join(r.root, 'outside.txt');
  fs.writeFileSync(outside, 'sentinel');
  r.retag();
  r.git('switch', '-q', 'main');
  fs.symlinkSync(outside, path.join(r.repo, 'src', 'Link.js'));
  r.git('add', '-A');
  r.git('commit', '-q', '-m', 'link');
  r.git('push', '-q', 'origin', 'main');
  r.git('tag', '-a', 'v1.2.3', '-m', 'v1.2.3');
  r.git('push', '-q', 'origin', 'v1.2.3');
  r.git('switch', '-q', '--detach', 'v1.2.3');
  refused(r, r.run(), /not regular files: src\/Link\.js/);
  assert.strictEqual(fs.readFileSync(outside, 'utf8'), 'sentinel');
});

test('release: refuses a committed src/Build.js', () => {
  const r = setup();
  r.retag();
  r.git('switch', '-q', 'main');
  fs.writeFileSync(path.join(r.repo, 'src', 'Build.js'), "var GN_BUILD_ = {version: 'v9.9.9', commit: 'x'};\n");
  r.git('add', '-f', 'src/Build.js');
  r.git('commit', '-q', '-m', 'build');
  r.git('push', '-q', 'origin', 'main');
  r.git('tag', '-a', 'v1.2.3', '-m', 'v1.2.3');
  r.git('push', '-q', 'origin', 'v1.2.3');
  r.git('switch', '-q', '--detach', 'v1.2.3');
  refused(r, r.run(), /src\/Build\.js is generated/);
});

test('release: uploads the committed bytes, not the working tree', () => {
  const r = setup();
  // assume-unchanged hides the edit from git status; the upload must still be the commit's.
  r.git('update-index', '--assume-unchanged', 'src/Code.js');
  fs.writeFileSync(path.join(r.repo, 'src', 'Code.js'), 'var tampered = 1;\n');
  const res = r.run();
  assert.strictEqual(res.status, 0, res.stderr);
  assert.ok(!r.read().includes('tampered'));
  assert.ok(r.read().includes('var x = 1;'));
});

test('release: a push that reports success but changed nothing records nothing', () => {
  const r = setup({silentPush: true});
  const res = r.run();
  assert.notStrictEqual(res.status, 0);
  assert.match(res.stderr, /does not match v1\.2\.3 after the push/);
  assert.ok(!/create-version/.test(r.read()));
});

test('release: local archive attributes cannot drop files from the upload', () => {
  const r = setup();
  fs.writeFileSync(path.join(r.repo, '.git', 'info', 'attributes'), 'src/Code.js export-ignore\n');
  const res = r.run();
  assert.strictEqual(res.status, 0, res.stderr);
  assert.match(r.read(), /^\.\/Code\.js$/m);
});

test('release: local replacement objects cannot change the upload', () => {
  const r = setup();
  const original = r.git('rev-parse', 'HEAD:src/Code.js');
  const fake = execFileSync('git', ['hash-object', '-w', '--stdin'], {cwd: r.repo, input: 'var replaced = 1;\n'}).toString().trim();
  r.git('replace', original, fake);
  const res = r.run();
  assert.strictEqual(res.status, 0, res.stderr);
  assert.ok(!r.read().includes('replaced'));
  assert.ok(r.read().includes('var x = 1;'));
});

test('release: refuses a tag without a manifest', () => {
  const r = setup();
  r.retag();
  r.git('switch', '-q', 'main');
  r.git('rm', '-q', 'src/appsscript.json');
  r.git('commit', '-q', '-m', 'no manifest');
  r.git('push', '-q', 'origin', 'main');
  r.git('tag', '-a', 'v1.2.3', '-m', 'v1.2.3');
  r.git('push', '-q', 'origin', 'v1.2.3');
  r.git('switch', '-q', '--detach', 'v1.2.3');
  refused(r, r.run(), /has no src\/appsscript\.json/);
});

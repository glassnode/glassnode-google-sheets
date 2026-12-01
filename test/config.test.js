// The public repository commits only the production environment; other
// environments come from a git-ignored src/Config.local.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load(local, envProperty) {
  const ctx = {
    PropertiesService: {getScriptProperties: () => ({getProperty: () => envProperty || null})},
  };
  vm.createContext(ctx);
  for (const f of ['Config.js', 'Lib.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8'), ctx, {filename: f});
  }
  if (local) ctx.GN_LOCAL_ENVIRONMENTS_ = local;
  return ctx;
}

const DEV = {
  authDomain: 'https://auth.dev.example',
  audience: 'https://api.dev.example',
  apiBase: 'https://api.dev.example',
  clientId: 'dev-client',
};

test('config: only production is committed', () => {
  assert.deepStrictEqual(Object.keys(load().GN_ENVIRONMENTS_), ['prod']);
});

test('config: the manifest allows exactly the committed hosts', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'appsscript.json'), 'utf8'));
  const envs = load().GN_ENVIRONMENTS_;
  const hosts = new Set();
  Object.values(envs).forEach(e => [e.authDomain, e.apiBase].forEach(u => hosts.add(u + '/')));
  assert.deepStrictEqual([...manifest.urlFetchWhitelist].sort(), [...hosts].sort());
});

test('config: GN_ENV can select an environment from Config.local.js', () => {
  const cfg = load({dev: DEV}, 'dev').gnConfig_();
  assert.strictEqual(cfg.env, 'dev');
  assert.strictEqual(cfg.apiBase, 'https://api.dev.example');
});

test('config: Config.local.js cannot replace production', () => {
  const cfg = load({prod: DEV}).gnConfig_();
  const clean = load().gnConfig_();
  for (const k of ['env', 'authDomain', 'audience', 'apiBase', 'clientId']) {
    assert.strictEqual(cfg[k], clean[k], k);
  }
});

test('config: without Config.local.js an unknown GN_ENV is an error', () => {
  assert.throws(() => load(null, 'dev').gnConfig_(), /Unknown GN_ENV "dev"/);
});

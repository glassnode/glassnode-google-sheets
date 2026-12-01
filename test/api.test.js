// Api.js against stubbed Apps Script services.
const test = require('node:test');
const assert = require('node:assert');
const {load, seedSession, idToken} = require('./harness');

const FILES = ['Config.js', 'Lib.js', 'Auth.js', 'Api.js'];
const ASSETS = {data: [{id: 'BTC'}]};

test('api: the cache key comes from the same session as the token', () => {
  const env = load(FILES, () => ({body: ASSETS}));
  seedSession(env.props, true);
  // Account B signs in right after the token is read: on the second read of the store.
  let reads = 0;
  env.hooks.onGetProps = () => {
    if (++reads !== 2) return;
    env.ctx.gnSaveTokens_(
      {access_token: 'access-b', refresh_token: 'refresh-b', expires_in: 3600, id_token: idToken('b@example.test')},
      true
    );
  };
  env.ctx.gnApiGet_('/v1/metadata/assets', {}, 60);
  const url = env.ctx.gnConfig_().apiBase + '/v1/metadata/assets?source=sheets-add-on';
  const sentWith = env.fetches[0].opts.headers.Authorization;
  assert.strictEqual(sentWith, 'Bearer access-a1');
  const keyA = env.ctx.gnCacheKey_({sessionId: 'session-a', epoch: '0'}, url);
  assert.ok(env.docCache.has(keyA), 'response filed under the session that fetched it');
  assert.strictEqual(env.docCache.size, 1);
});

test('api: a cache error on the in-flight marker still returns the data', () => {
  const env = load(FILES, () => ({body: ASSETS}));
  seedSession(env.props, true);
  env.hooks.onCachePut = k => {
    if (k.endsWith(':f')) throw new Error('cache unavailable');
  };
  assert.strictEqual(JSON.stringify(env.ctx.gnApiGet_('/v1/metadata/assets', {}, 60)), JSON.stringify(ASSETS));
});

test('api: a 429 with a reset of 0 waits before retrying', () => {
  let calls = 0;
  const env = load(FILES, () =>
    ++calls === 1 ? {code: 429, body: {}, headers: {'X-Rate-Limit-Reset': '0'}} : {body: ASSETS}
  );
  seedSession(env.props, true);
  assert.strictEqual(JSON.stringify(env.ctx.gnApiGet_('/v1/metadata/assets', {}, 60)), JSON.stringify(ASSETS));
  assert.ok(env.sleeps.some(ms => ms >= 1000), 'slept ' + JSON.stringify(env.sleeps));
});

test('api: a 401 that ends with another account signed in stops instead of mixing sessions', () => {
  let calls = 0;
  const env = load(FILES, (url, opts, ctx) => {
    if (!url.includes('/v1/')) return null;
    if (++calls === 1) {
      ctx.gnSaveTokens_(
        {access_token: 'access-b', refresh_token: 'refresh-b', expires_in: 3600, id_token: idToken('b@example.test', 'auth0|b')},
        true
      );
      return {code: 401, body: {}};
    }
    return {body: ASSETS};
  });
  seedSession(env.props, true);
  assert.throws(() => env.ctx.gnApiGet_('/v1/metadata/assets', {}, 60), /session changed/);
  assert.strictEqual(calls, 1);
});

test('api: the rate-limit wait holds even when the shared cache write fails', () => {
  let calls = 0;
  const env = load(FILES, () =>
    ++calls === 1 ? {code: 429, body: {}, headers: {'X-Rate-Limit-Reset': '3'}} : {body: ASSETS}
  );
  seedSession(env.props, true);
  env.hooks.onCachePut = k => {
    if (k.startsWith('gn:rl:')) throw new Error('cache unavailable');
  };
  assert.strictEqual(JSON.stringify(env.ctx.gnApiGet_('/v1/metadata/assets', {}, 60)), JSON.stringify(ASSETS));
  assert.ok(env.sleeps.some(ms => ms >= 3000), 'slept ' + JSON.stringify(env.sleeps));
});

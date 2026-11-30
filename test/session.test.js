// Sign-in, refresh and sign-out edge cases from the 2026-11-26 audit's hardening notes.
const test = require('node:test');
const assert = require('node:assert');
const {load, seedSession, idToken} = require('./harness');

const AUTH = ['Config.js', 'Lib.js', 'Auth.js'];
const grant = opts => opts.payload && opts.payload.grant_type;
const revokes = fetches => fetches.filter(f => f.url.endsWith('/oauth/revoke'));

test('session: a sign-out landing just before the refresh write leaves no access token', () => {
  const env = load(AUTH, (url, opts) =>
    grant(opts) === 'refresh_token' ? {body: {access_token: 'access-a2', expires_in: 3600}} : null
  );
  seedSession(env.props, false);
  env.hooks.onSet = () => {
    env.hooks.onSet = null;
    env.ctx.gnClearSession_();
  };
  try {
    env.ctx.gnGetAccessToken_();
  } catch (e) {
    // Either outcome is fine as long as no orphaned token stays behind.
  }
  assert.strictEqual(env.props.GN_ACCESS_TOKEN, undefined);
  assert.strictEqual(env.props.GN_EXPIRES_AT, undefined);
});

test('session: sign-out reports a failed revoke', () => {
  const env = load(AUTH, url => (url.endsWith('/oauth/revoke') ? {code: 503, body: {error: 'unavailable'}} : null));
  seedSession(env.props, true);
  const status = env.ctx.gnAuthSignOut();
  assert.strictEqual(status.signedIn, false);
  assert.strictEqual(status.revokeFailed, true);
  assert.strictEqual(env.props.GN_REFRESH_TOKEN, undefined);
});

test('session: sign-out with a successful revoke does not report a failure', () => {
  const env = load(AUTH, () => null);
  seedSession(env.props, true);
  const status = env.ctx.gnAuthSignOut();
  assert.strictEqual(status.signedIn, false);
  assert.ok(!status.revokeFailed);
});

test('session: a sign-in landing during sign-out is kept', () => {
  const env = load(AUTH, (url, opts, ctx) => {
    if (url.endsWith('/oauth/revoke') && opts.payload.token === 'refresh-a') {
      ctx.gnSaveTokens_(
        {access_token: 'access-b', refresh_token: 'refresh-b', expires_in: 3600, id_token: idToken('b@example.test')},
        true
      );
    }
    return null;
  });
  seedSession(env.props, true);
  env.ctx.gnAuthSignOut();
  assert.strictEqual(env.props.GN_REFRESH_TOKEN, 'refresh-b');
  assert.strictEqual(env.props.GN_USER, 'b@example.test');
});

test('session: signing in again revokes the previous refresh token', () => {
  const env = load(AUTH, (url, opts) =>
    grant(opts) === 'urn:ietf:params:oauth:grant-type:device_code'
      ? {body: {access_token: 'access-b', refresh_token: 'refresh-b', expires_in: 3600, id_token: idToken('b@example.test')}}
      : null
  );
  seedSession(env.props, true);
  env.userCache.set('gn_device_sheet', 'device-code');
  assert.strictEqual(env.ctx.gnAuthPoll().status, 'ok');
  assert.strictEqual(env.props.GN_REFRESH_TOKEN, 'refresh-b');
  assert.deepStrictEqual(revokes(env.fetches).map(f => f.opts.payload.token), ['refresh-a']);
});

test('session: when the new session cannot be saved, its refresh token is revoked', () => {
  const env = load(AUTH, (url, opts) =>
    grant(opts) === 'urn:ietf:params:oauth:grant-type:device_code'
      ? {body: {access_token: 'access-b', refresh_token: 'refresh-b', expires_in: 3600, id_token: idToken('b@example.test')}}
      : null
  );
  env.userCache.set('gn_device_sheet', 'device-code');
  env.hooks.onSet = () => {
    throw new Error('storage quota');
  };
  let message = '';
  try {
    env.ctx.gnAuthPoll();
  } catch (e) {
    message = e.message;
  }
  assert.deepStrictEqual(revokes(env.fetches).map(f => f.opts.payload.token), ['refresh-b']);
  assert.ok(!/refresh-b|access-b/.test(message));
});

test('session: a session from another environment is revoked there and cleared', () => {
  const env = load(AUTH, () => null);
  env.ctx.GN_ENVIRONMENTS_.other = {
    authDomain: 'https://auth.other.example',
    audience: 'https://api.other.example',
    apiBase: 'https://api.other.example',
    clientId: 'other-client',
  };
  seedSession(env.props, true);
  env.props.GN_SESSION_ENV = 'other';
  assert.strictEqual(env.ctx.gnAuthStatus().signedIn, false);
  const r = revokes(env.fetches);
  assert.strictEqual(r.length, 1);
  assert.strictEqual(r[0].url, 'https://auth.other.example/oauth/revoke');
  assert.strictEqual(r[0].opts.payload.client_id, 'other-client');
  assert.strictEqual(env.props.GN_REFRESH_TOKEN, undefined);
  assert.strictEqual(env.props.GN_SESSION_ENV, undefined);
});

test('session: the sign-in link must be https on the configured auth host', () => {
  for (const [link, ok] of [
    ['https://auth.glassnode.com/activate?user_code=ABCD', true],
    ['https://evil.example/activate', false],
    ['http://auth.glassnode.com/activate', false],
    ['https://auth.glassnode.com.evil.example/activate', false],
    ['javascript:alert(1)', false],
  ]) {
    const env = load(AUTH, () => ({
      body: {device_code: 'd', user_code: 'ABCD', verification_uri_complete: link, interval: 5, expires_in: 900},
    }));
    if (ok) assert.strictEqual(env.ctx.gnAuthStart().verificationUrl, link);
    else assert.throws(() => env.ctx.gnAuthStart(), /sign-in link/i, link);
  }
});

test('session: after a failed refresh, cells wait before calling Auth0 again', () => {
  const env = load(AUTH, (url, opts) => (grant(opts) === 'refresh_token' ? {code: 503, body: {error: 'unavailable'}} : null));
  seedSession(env.props, false);
  assert.throws(() => env.ctx.gnGetAccessToken_(), /Could not refresh/);
  assert.throws(() => env.ctx.gnGetAccessToken_(), /Could not refresh/);
  assert.strictEqual(env.fetches.length, 1);
});

test('session: the same account signing in again does not revoke its old token', () => {
  // With "Refresh Token Revocation Deletes Grant" on, that would revoke the new token too.
  const env = load(AUTH, (url, opts) =>
    grant(opts) === 'urn:ietf:params:oauth:grant-type:device_code'
      ? {body: {access_token: 'access-a9', refresh_token: 'refresh-a9', expires_in: 3600, id_token: idToken('a@example.test')}}
      : null
  );
  seedSession(env.props, true);
  env.userCache.set('gn_device_sheet', 'device-code');
  assert.strictEqual(env.ctx.gnAuthPoll().status, 'ok');
  assert.strictEqual(revokes(env.fetches).length, 0);
});

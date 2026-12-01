// Sign-in, refresh and sign-out edge cases from the 2026-11-26 audit's hardening notes.
const test = require('node:test');
const assert = require('node:assert');
const {load, seedSession, idToken} = require('./harness');

const AUTH = ['Config.js', 'Lib.js', 'Auth.js'];
const DEVICE = 'urn:ietf:params:oauth:grant-type:device_code';
const grant = opts => opts.payload && opts.payload.grant_type;
const revokes = fetches => fetches.filter(f => f.url.endsWith('/oauth/revoke'));
const signInAs = (email, sub, refresh) => (url, opts) =>
  grant(opts) === DEVICE
    ? {body: {access_token: 'access-new', refresh_token: refresh || 'refresh-new', expires_in: 3600, id_token: idToken(email, sub)}}
    : null;

test('session: without the lock, a refresh writes nothing to the stored session', () => {
  const env = load(
    AUTH,
    (url, opts) => (grant(opts) === 'refresh_token' ? {body: {access_token: 'access-a2', expires_in: 3600}} : null),
    {lock: false}
  );
  seedSession(env.props, false);
  let writes = 0;
  env.hooks.onSet = () => writes++;
  assert.strictEqual(env.ctx.gnGetAccessToken_(), 'access-a2');
  assert.strictEqual(writes, 0);
  assert.strictEqual(env.props.GN_ACCESS_TOKEN, 'access-a1');
});

test('session: without the lock, a dead refresh token does not clear the session', () => {
  const env = load(AUTH, (url, opts) => (grant(opts) === 'refresh_token' ? {code: 403, body: {error: 'invalid_grant'}} : null), {
    lock: false,
  });
  seedSession(env.props, false);
  assert.throws(() => env.ctx.gnGetAccessToken_(), /expired/);
  assert.strictEqual(env.props.GN_REFRESH_TOKEN, 'refresh-a');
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
  assert.deepStrictEqual(revokes(env.fetches).map(f => f.opts.payload.token), ['refresh-a']);
});

test('session: sign-out without the lock asks to retry and changes nothing', () => {
  const env = load(AUTH, () => null, {lock: false});
  seedSession(env.props, true);
  assert.throws(() => env.ctx.gnAuthSignOut(), /busy/);
  assert.strictEqual(env.props.GN_REFRESH_TOKEN, 'refresh-a');
  assert.strictEqual(revokes(env.fetches).length, 0);
});

test('session: a different account signing in revokes the previous refresh token', () => {
  const env = load(AUTH, signInAs('b@example.test', 'auth0|b'));
  seedSession(env.props, true);
  env.userCache.set('gn_device_sheet', 'device-code');
  assert.strictEqual(env.ctx.gnAuthPoll().status, 'ok');
  assert.strictEqual(env.props.GN_REFRESH_TOKEN, 'refresh-new');
  assert.strictEqual(env.props.GN_SUBJECT, 'auth0|b');
  assert.deepStrictEqual(revokes(env.fetches).map(f => f.opts.payload.token), ['refresh-a']);
});

test('session: accounts are told apart by subject, not by the label', () => {
  // Same label, different account: revoke.
  let env = load(AUTH, signInAs('a@example.test', 'auth0|other'));
  seedSession(env.props, true);
  env.userCache.set('gn_device_sheet', 'device-code');
  env.ctx.gnAuthPoll();
  assert.strictEqual(revokes(env.fetches).length, 1);
  // Same account with a new email: don't. With "Refresh Token Revocation
  // Deletes Grant" on, that would revoke the new token too.
  env = load(AUTH, signInAs('new@example.test', 'auth0|a'));
  seedSession(env.props, true);
  env.userCache.set('gn_device_sheet', 'device-code');
  env.ctx.gnAuthPoll();
  assert.strictEqual(revokes(env.fetches).length, 0);
});

test('session: a stored session without a subject is not revoked on sign-in', () => {
  const env = load(AUTH, signInAs('b@example.test', 'auth0|b'));
  seedSession(env.props, true);
  delete env.props.GN_SUBJECT; // stored before this release
  env.userCache.set('gn_device_sheet', 'device-code');
  env.ctx.gnAuthPoll();
  assert.strictEqual(revokes(env.fetches).length, 0);
});

test('session: when the new session cannot be saved, its refresh token is revoked', () => {
  const env = load(AUTH, signInAs('b@example.test', 'auth0|b'));
  env.userCache.set('gn_device_sheet', 'device-code');
  env.hooks.onSet = () => {
    throw new Error('storage quota');
  };
  assert.throws(
    () => env.ctx.gnAuthPoll(),
    e => /Could not save the Glassnode session/.test(e.message) && !/refresh-new|access-new/.test(e.message)
  );
  assert.deepStrictEqual(revokes(env.fetches).map(f => f.opts.payload.token), ['refresh-new']);
});

test('session: a sign-in poll without the lock stays pending and keeps the code', () => {
  const env = load(AUTH, signInAs('b@example.test', 'auth0|b'), {lock: false});
  env.userCache.set('gn_device_sheet', 'device-code');
  assert.strictEqual(env.ctx.gnAuthPoll().status, 'pending');
  assert.strictEqual(env.fetches.length, 0);
  assert.strictEqual(env.userCache.get('gn_device_sheet'), 'device-code');
});

const OTHER = {
  authDomain: 'https://auth.other.example',
  audience: 'https://api.other.example',
  apiBase: 'https://api.other.example',
  clientId: 'other-client',
};

test('session: signing in over a session from another environment revokes it at its tenant', () => {
  const env = load(AUTH, signInAs('b@example.test', 'auth0|b'));
  env.ctx.GN_ENVIRONMENTS_.other = OTHER;
  seedSession(env.props, true);
  env.props.GN_SESSION_ENV = 'other';
  env.userCache.set('gn_device_sheet', 'device-code');
  assert.strictEqual(env.ctx.gnAuthPoll().status, 'ok');
  const r = revokes(env.fetches);
  assert.deepStrictEqual(r.map(f => [f.url, f.opts.payload.client_id, f.opts.payload.token]), [
    ['https://auth.other.example/oauth/revoke', 'other-client', 'refresh-a'],
  ]);
});

test('session: signing out over a session from another environment revokes it at its tenant', () => {
  const env = load(AUTH, () => null);
  env.ctx.GN_ENVIRONMENTS_.other = OTHER;
  seedSession(env.props, true);
  env.props.GN_SESSION_ENV = 'other';
  const status = env.ctx.gnAuthSignOut();
  assert.ok(!status.revokeFailed);
  assert.deepStrictEqual(revokes(env.fetches).map(f => f.url), ['https://auth.other.example/oauth/revoke']);
  assert.strictEqual(env.props.GN_REFRESH_TOKEN, undefined);
});

test('session: overlapping sign-ins exchange their codes one at a time', () => {
  // The second poll's exchange runs inside the first one's save: with the lock
  // held, it must not reach Auth0 until the first has saved and revoked.
  const env = load(AUTH, (url, opts, ctx) => {
    if (grant(opts) !== DEVICE) return null;
    return {body: {access_token: 'access-b', refresh_token: 'refresh-b', expires_in: 3600, id_token: idToken('b@example.test', 'auth0|b')}};
  });
  let held = false;
  env.ctx.LockService.getDocumentLock = () => ({
    tryLock: () => (held ? false : (held = true)),
    releaseLock: () => (held = false),
  });
  seedSession(env.props, true);
  env.userCache.set('gn_device_sheet', 'device-code');
  let inner = null;
  env.hooks.onSet = () => {
    env.hooks.onSet = null;
    env.userCache.set('gn_device_sheet', 'device-code-2'); // another editor's own user cache
    inner = env.ctx.gnAuthPoll();
  };
  assert.strictEqual(env.ctx.gnAuthPoll().status, 'ok');
  assert.strictEqual(inner.status, 'pending');
  assert.strictEqual(env.fetches.filter(f => grant(f.opts) === DEVICE).length, 1);
});

test('session: a device-cache error after sign-in does not lose the session', () => {
  const env = load(AUTH, signInAs('b@example.test', 'auth0|b'));
  env.userCache.set('gn_device_sheet', 'device-code');
  env.ctx.CacheService.getUserCache = () => ({
    get: () => 'device-code',
    put: () => {},
    remove: () => {
      throw new Error('cache unavailable');
    },
  });
  assert.strictEqual(env.ctx.gnAuthPoll().status, 'ok');
  assert.strictEqual(env.props.GN_REFRESH_TOKEN, 'refresh-new');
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

test('session: a network error on refresh also starts the cooldown', () => {
  const env = load(AUTH, (url, opts) => {
    if (grant(opts) === 'refresh_token') throw new Error('DNS error');
    return null;
  });
  seedSession(env.props, false);
  assert.throws(() => env.ctx.gnGetAccessToken_(), /Could not refresh/);
  assert.throws(() => env.ctx.gnGetAccessToken_(), /Could not refresh/);
  assert.strictEqual(env.fetches.length, 1);
});

test('session: a store read failing after Auth0 issued tokens revokes them', () => {
  const env = load(AUTH, signInAs('b@example.test', 'auth0|b'));
  env.userCache.set('gn_device_sheet', 'device-code');
  env.hooks.onGetProps = () => {
    throw new Error('read failed');
  };
  assert.throws(() => env.ctx.gnAuthPoll(), /Could not save the Glassnode session/);
  assert.deepStrictEqual(revokes(env.fetches).map(f => f.opts.payload.token), ['refresh-new']);
});

test('session: a poll during the revocation of the replaced session stays pending', () => {
  let held = false;
  let inner = null;
  const env = load(AUTH, (url, opts, ctx) => {
    if (url.endsWith('/oauth/revoke') && inner === null) {
      env.userCache.set('gn_device_sheet', 'device-code-2'); // another editor's own user cache
      inner = ctx.gnAuthPoll();
    }
    return signInAs('b@example.test', 'auth0|b')(url, opts);
  });
  env.ctx.LockService.getDocumentLock = () => ({
    tryLock: () => (held ? false : (held = true)),
    releaseLock: () => (held = false),
  });
  seedSession(env.props, true);
  env.userCache.set('gn_device_sheet', 'device-code');
  assert.strictEqual(env.ctx.gnAuthPoll().status, 'ok');
  assert.strictEqual(inner.status, 'pending');
  assert.strictEqual(env.fetches.filter(f => grant(f.opts) === DEVICE).length, 1);
});

test('session: the status names the build the add-on runs', () => {
  const env = load(AUTH, () => null);
  assert.strictEqual(env.ctx.gnAuthStatus().build, 'development build');
  env.ctx.GN_BUILD_ = {version: 'v0.3.0', commit: '18edcd0a4d1e0000000000000000000000000000'};
  assert.strictEqual(env.ctx.gnAuthStatus().build, 'v0.3.0 · 18edcd0');
});

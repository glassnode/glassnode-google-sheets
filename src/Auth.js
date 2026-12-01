/**
 * Glassnode sign-in via the Auth0 device authorization flow.
 *
 * The session (access + refresh token) is stored in the spreadsheet's document
 * properties, so formulas work for everyone who can use the sheet and run on
 * the account of the person who signed in. Custom functions cannot read
 * per-user storage, which is why the session is per spreadsheet.
 *
 * Every write to the stored session happens under the document lock, so
 * sign-in, sign-out and refreshes can't interleave their writes. Reads take no
 * lock.
 *
 * Functions ending in "_" are private: they cannot be called from a cell or
 * from the sidebar. Nothing public ever returns a token.
 */

var GN_PROP_ = {
  access: 'GN_ACCESS_TOKEN',
  refresh: 'GN_REFRESH_TOKEN',
  expiresAt: 'GN_EXPIRES_AT', // epoch ms
  user: 'GN_USER', // display label only
  subject: 'GN_SUBJECT', // the account's Auth0 `sub`, to tell accounts apart
  session: 'GN_SESSION_ID', // changes on every sign-in; part of the cache key
  env: 'GN_SESSION_ENV', // environment the session was issued by
  epoch: 'GN_CACHE_EPOCH', // bumped by "Refresh all formulas"
};
var GN_EXPIRY_SKEW_MS_ = 5 * 60 * 1000;
var GN_LOCK_WAIT_MS_ = 10 * 1000;
// After a refresh fails for a reason other than a dead session, cells wait this
// long before asking Auth0 again, so a persistent error doesn't mean one call
// per cell.
var GN_REFRESH_COOLDOWN_S_ = 30;
var GN_MSG_SIGN_IN_ = 'Not signed in to Glassnode. Open Extensions > Glassnode > Open and sign in.';
var GN_MSG_EXPIRED_ = 'Glassnode session expired. Open Extensions > Glassnode > Open and sign in again.';
var GN_MSG_REFRESH_FAILED_ = 'Could not refresh the Glassnode session. Try again shortly.';
var GN_MSG_BUSY_ = 'Glassnode is busy in this spreadsheet. Try again in a moment.';

function gnStore_() {
  return PropertiesService.getDocumentProperties();
}

function gnReadSession_() {
  var p = gnStore_().getProperties();
  // A session issued by another environment is unusable here: treat the sheet
  // as signed out instead of sending one tenant's tokens to another.
  var ours = p[GN_PROP_.env] === gnConfig_().env;
  return {
    accessToken: (ours && p[GN_PROP_.access]) || '',
    refreshToken: (ours && p[GN_PROP_.refresh]) || '',
    expiresAt: ours ? Number(p[GN_PROP_.expiresAt]) || 0 : 0,
    user: (ours && p[GN_PROP_.user]) || '',
    subject: (ours && p[GN_PROP_.subject]) || '',
    sessionId: (ours && p[GN_PROP_.session]) || '',
    epoch: p[GN_PROP_.epoch] || '0',
  };
}

function gnAccessValid_(s) {
  // Every sign-in stores a session ID; an access token without one is left over.
  return !!s.sessionId && !!s.accessToken && s.expiresAt - GN_EXPIRY_SKEW_MS_ > Date.now();
}

/**
 * Run fn(locked) under the document lock. fn runs even when the lock can't be
 * had; `locked` then is false and fn must not write the session.
 */
function gnWithSessionLock_(fn) {
  var lock = null;
  try {
    lock = LockService.getDocumentLock();
    if (!lock.tryLock(GN_LOCK_WAIT_MS_)) lock = null;
  } catch (e) {
    lock = null;
  }
  try {
    return fn(!!lock);
  } finally {
    if (lock) lock.releaseLock();
  }
}

/** Run fn under the document lock, or throw a retryable error. */
function gnRequireSessionLock_(fn) {
  return gnWithSessionLock_(function (locked) {
    if (!locked) throw new Error(GN_MSG_BUSY_);
    return fn();
  });
}

/** Delete the stored session. Call only while holding the document lock. */
function gnClearSession_() {
  var store = gnStore_();
  var keys = [
    GN_PROP_.access,
    GN_PROP_.refresh,
    GN_PROP_.expiresAt,
    GN_PROP_.user,
    GN_PROP_.subject,
    GN_PROP_.session,
    GN_PROP_.env,
  ];
  keys.forEach(function (k) {
    store.deleteProperty(k);
  });
}

/**
 * A session left by another environment (GN_ENV was switched). It is unusable
 * here and would come back if the environment were switched back, so revoke it
 * at its own tenant when that environment is known, and clear it. Skipped when
 * the lock is busy; the next call tries again.
 */
function gnDropForeignSession_() {
  var env = gnStore_().getProperty(GN_PROP_.env);
  if (!env || env === gnConfig_().env) return;
  gnWithSessionLock_(function (locked) {
    if (!locked) return;
    var p = gnStore_().getProperties();
    if (p[GN_PROP_.env] !== env) return;
    gnRevokeStored_(p);
    gnClearSession_();
  });
}

/**
 * Revoke the refresh token in raw stored properties at the tenant that issued
 * it, whichever environment that is. Call while holding the lock.
 *
 * @return {boolean} True when there was nothing to revoke or Auth0 confirmed it.
 */
function gnRevokeStored_(p) {
  var token = p[GN_PROP_.refresh];
  if (!token) return true;
  var env = p[GN_PROP_.env];
  var settings = env === gnConfig_().env ? gnConfig_() : GN_ENVIRONMENTS_[env];
  return settings ? gnRevoke_(token, settings) : false;
}

/**
 * After a sign-in replaced the raw stored properties `p`, revoke the replaced
 * refresh token: always when another environment issued it, and otherwise only
 * when it is known to belong to another account. With the tenant setting
 * "Refresh Token Revocation Deletes Grant" on, revoking a token of the same
 * account would also revoke the new one. Call while holding the lock.
 */
function gnRevokeReplaced_(p, newSubject, newRefreshToken) {
  var old = p[GN_PROP_.refresh];
  if (!old || old === newRefreshToken) return;
  if (p[GN_PROP_.env] !== gnConfig_().env) {
    gnRevokeStored_(p);
    return;
  }
  var oldSubject = p[GN_PROP_.subject];
  if (oldSubject && newSubject && oldSubject !== String(newSubject)) gnRevoke_(old);
}

/**
 * Revoke a refresh token. Best effort.
 *
 * @param {Object=} settings Environment to revoke at; defaults to the active one.
 * @return {boolean} True when Auth0 confirmed the revocation.
 */
function gnRevoke_(refreshToken, settings) {
  var cfg = settings || gnConfig_();
  try {
    return gnAuthPost_('/oauth/revoke', {client_id: cfg.clientId, token: refreshToken}, cfg).code === 200;
  } catch (e) {
    return false;
  }
}

/**
 * POST a form to an Auth0 tenant. Returns {code, body}.
 *
 * @param {Object=} settings Environment to post to; defaults to the active one.
 */
function gnAuthPost_(path, form, settings) {
  var resp = UrlFetchApp.fetch((settings || gnConfig_()).authDomain + path, {
    method: 'post',
    payload: form,
    muteHttpExceptions: true,
  });
  var body = {};
  try {
    body = JSON.parse(resp.getContentText()) || {};
  } catch (e) {
    body = {error: 'invalid_response', error_description: 'HTTP ' + resp.getResponseCode()};
  }
  return {code: resp.getResponseCode(), body: body};
}

/** Return a usable access token. See gnGetSession_. */
function gnGetAccessToken_(rejectedToken) {
  return gnGetSession_(rejectedToken).accessToken;
}

/**
 * Return the session with a usable access token, refreshing it when it is
 * close to expiry. The token and the rest of the session (its ID for the cache
 * key) come from one snapshot. Safe to call from custom functions.
 *
 * @param {string=} rejectedToken An access token the API just rejected with
 *     401. Forces a refresh unless another execution already replaced it.
 */
function gnGetSession_(rejectedToken) {
  var usable = function (s) {
    return gnAccessValid_(s) && s.accessToken !== rejectedToken;
  };
  var s = gnReadSession_();
  if (!s.accessToken && !s.refreshToken) throw new Error(GN_MSG_SIGN_IN_);
  if (usable(s)) return s;
  if (!s.refreshToken) throw new Error(GN_MSG_EXPIRED_);

  // Many cells can recalculate at once. The lock keeps them from all
  // refreshing; whoever gets it first refreshes and the rest re-read. Without
  // the lock, the refreshed token serves this call only and is not stored, so
  // it can't land on top of a sign-out or another account's sign-in. Refresh
  // tokens are non-rotating, so refreshing without the lock is still safe.
  return gnWithSessionLock_(function (locked) {
    s = gnReadSession_();
    if (usable(s)) return s;
    if (!s.refreshToken) throw new Error(s.accessToken ? GN_MSG_EXPIRED_ : GN_MSG_SIGN_IN_);
    var cache = CacheService.getDocumentCache();
    var cooldownKey = 'gn:rf:' + s.sessionId;
    if (cache.get(cooldownKey)) throw new Error(GN_MSG_REFRESH_FAILED_);

    var r;
    try {
      r = gnAuthPost_('/oauth/token', {
        grant_type: 'refresh_token',
        client_id: gnConfig_().clientId,
        refresh_token: s.refreshToken,
      });
    } catch (e) {
      gnCachePut_(cache, cooldownKey, '1', GN_REFRESH_COOLDOWN_S_);
      throw new Error(GN_MSG_REFRESH_FAILED_);
    }
    // Someone signed out or in while the request ran (possible only without
    // the lock): their state wins.
    var now = gnReadSession_();
    if (!gnSameSession_(s, now)) {
      if (usable(now)) return now;
      throw new Error(now.refreshToken ? GN_MSG_EXPIRED_ : GN_MSG_SIGN_IN_);
    }
    if (r.code === 200 && r.body.access_token) {
      if (locked) gnSaveTokens_(r.body, false);
      s.accessToken = r.body.access_token;
      s.expiresAt = Date.now() + (Number(r.body.expires_in) || 0) * 1000;
      return s;
    }
    if (r.body.error === 'invalid_grant') {
      // The refresh token was revoked or hit its inactivity limit.
      if (locked) gnClearSession_();
      throw new Error(GN_MSG_EXPIRED_);
    }
    gnCachePut_(cache, cooldownKey, '1', GN_REFRESH_COOLDOWN_S_);
    throw new Error(
      'Could not refresh the Glassnode session (' + (r.body.error || 'HTTP ' + r.code) + '). Try again shortly.'
    );
  });
}

function gnIdClaims_(idToken) {
  return gnJwtPayload_(idToken, function (part) {
    return Utilities.newBlob(Utilities.base64DecodeWebSafe(part)).getDataAsString();
  });
}

/**
 * Persist a token response. On a fresh login also start a new cache session.
 * Call only while holding the document lock.
 */
function gnSaveTokens_(tokens, isLogin) {
  var props = {};
  props[GN_PROP_.access] = tokens.access_token;
  props[GN_PROP_.expiresAt] = String(Date.now() + (Number(tokens.expires_in) || 0) * 1000);
  // Auth0 only returns a refresh token when it issues a new one.
  if (tokens.refresh_token) props[GN_PROP_.refresh] = tokens.refresh_token;
  if (isLogin) {
    // Unverified claims: a label and an account identifier, never used to authorize.
    var claims = gnIdClaims_(tokens.id_token);
    props[GN_PROP_.user] = claims.email || claims.name || 'Glassnode account';
    props[GN_PROP_.subject] = claims.sub ? String(claims.sub) : '';
    props[GN_PROP_.session] = Utilities.getUuid();
    props[GN_PROP_.env] = gnConfig_().env;
  }
  gnStore_().setProperties(props, false);
}

function gnDeviceCacheKey_() {
  return 'gn_device_' + SpreadsheetApp.getActive().getId();
}

// ---------------------------------------------------------------------------
// Sidebar API. These are called through google.script.run and return status
// only, never tokens or the device code.
// ---------------------------------------------------------------------------

/**
 * The release this code came from: scripts/release.sh adds GN_BUILD_ to the
 * upload. A push from a working copy has none.
 */
function gnBuildLabel_() {
  if (typeof GN_BUILD_ === 'undefined' || !GN_BUILD_) return 'development build';
  return GN_BUILD_.version + ' · ' + String(GN_BUILD_.commit).slice(0, 7);
}

/** Current sign-in state for the sidebar. */
function gnAuthStatus() {
  gnDropForeignSession_();
  var s = gnReadSession_();
  var env = gnConfig_().env;
  // The environment is only reported when it is not production.
  return {
    signedIn: !!(s.refreshToken || gnAccessValid_(s)),
    user: s.user,
    env: env === GN_DEFAULT_ENV_ ? '' : env,
    build: gnBuildLabel_(),
  };
}

/** Start the device flow. Returns the code and link to show to the user. */
function gnAuthStart() {
  if (!gnConfig_().clientId) {
    throw new Error('Sign-in is not configured for the "' + gnConfig_().env + '" environment (missing client ID).');
  }
  gnDropForeignSession_();
  var r = gnAuthPost_('/oauth/device/code', {
    client_id: gnConfig_().clientId,
    audience: gnConfig_().audience,
    scope: gnConfig_().scope,
  });
  if (r.code !== 200 || !r.body.device_code) {
    throw new Error('Could not start sign-in: ' + (r.body.error_description || r.body.error || 'HTTP ' + r.code));
  }
  // The sidebar opens this link: it must be the configured Auth0 host over https.
  if (!gnIsAuthLink_(r.body.verification_uri_complete, gnConfig_().authDomain)) {
    throw new Error('Could not start sign-in: Auth0 returned an unexpected sign-in link.');
  }
  var ttl = Math.min(Number(r.body.expires_in) || 900, 21600);
  // The device code stays server-side, in a cache private to this Google user.
  CacheService.getUserCache().put(gnDeviceCacheKey_(), r.body.device_code, ttl);
  return {
    userCode: r.body.user_code,
    verificationUrl: r.body.verification_uri_complete,
    interval: Number(r.body.interval) || 5,
    expiresIn: ttl,
  };
}

/**
 * Poll once for completion of the device flow. The code exchange, the save and
 * the revocation of the replaced session run under one lock, so overlapping
 * sign-ins and sign-outs can't interleave; when the lock is busy the poll just
 * stays pending.
 */
function gnAuthPoll() {
  var cache = CacheService.getUserCache();
  var deviceCode = cache.get(gnDeviceCacheKey_());
  if (!deviceCode) return {status: 'expired'};
  var out = gnWithSessionLock_(function (locked) {
    if (!locked) return {result: {status: 'pending'}};
    var r = gnAuthPost_('/oauth/token', {
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      client_id: gnConfig_().clientId,
      device_code: deviceCode,
    });
    if (r.code !== 200 || !r.body.access_token) return {r: r};
    if (!r.body.refresh_token) {
      return {result: {status: 'error', message: 'Sign-in did not return a long-lived session. Contact Glassnode support.'}};
    }
    var tokens = r.body;
    try {
      cache.remove(gnDeviceCacheKey_()); // the code is single-use anyway
    } catch (e) {
      // Not fatal.
    }
    var replaced;
    try {
      replaced = gnStore_().getProperties();
      gnSaveTokens_(tokens, true);
    } catch (e) {
      // Auth0 issued a session that isn't stored anywhere: revoke it.
      gnRevoke_(tokens.refresh_token);
      throw new Error('Could not save the Glassnode session. Please sign in again.');
    }
    gnRevokeReplaced_(replaced, gnIdClaims_(tokens.id_token).sub, tokens.refresh_token);
    return {result: {status: 'ok', user: gnReadSession_().user}};
  });
  if (out.result) return out.result;
  var r = out.r;
  switch (r.body.error) {
    case 'authorization_pending':
      return {status: 'pending'};
    case 'slow_down':
      return {status: 'pending', slowDown: true};
    case 'expired_token':
      cache.remove(gnDeviceCacheKey_());
      return {status: 'expired'};
    case 'access_denied':
      cache.remove(gnDeviceCacheKey_());
      return {status: 'denied'};
    default:
      return {status: 'error', message: r.body.error_description || r.body.error || 'HTTP ' + r.code};
  }
}

/**
 * Sign out: revoke the refresh token and clear the sheet's session, all under
 * the lock. The status says when Auth0 did not confirm the revocation; the
 * local session is cleared either way.
 */
function gnAuthSignOut() {
  var revokeFailed = false;
  gnRequireSessionLock_(function () {
    // The raw properties: a session from another environment is revoked at its own tenant.
    revokeFailed = !gnRevokeStored_(gnStore_().getProperties());
    gnClearSession_();
  });
  var status = gnAuthStatus();
  if (revokeFailed) status.revokeFailed = true;
  return status;
}

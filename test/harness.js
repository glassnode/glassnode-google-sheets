// Loads src/ files into a VM context with stubbed Apps Script services. Tokens
// here are fake. Hooks let a test land a concurrent change at an exact point.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function cacheOf(map, hooks) {
  return {
    get: k => (map.has(k) ? map.get(k) : null),
    put: (k, v) => {
      if (hooks.onCachePut) hooks.onCachePut(k, v);
      map.set(k, String(v));
    },
    remove: k => map.delete(k),
  };
}

/**
 * @param {string[]} files Files under src/ to load, in order.
 * @param {function(string, Object, Object): ?Object} respond Returns
 *     {code, body, headers} for a fetch; default 200 with {}.
 * @param {{lock: boolean}=} opts lock: false makes the document lock unavailable.
 */
function load(files, respond, opts) {
  const lockFree = !!(opts && opts.lock === false);
  const props = {};
  const docCache = new Map();
  const userCache = new Map();
  const fetches = [];
  const sleeps = [];
  const hooks = {};
  const store = {
    getProperties: () => {
      if (hooks.onGetProps) hooks.onGetProps();
      return {...props};
    },
    getProperty: k => (k in props ? props[k] : null),
    setProperties: p => {
      if (hooks.onSet) hooks.onSet(p);
      Object.assign(props, p);
    },
    setProperty: (k, v) => (props[k] = String(v)),
    deleteProperty: k => delete props[k],
  };
  const ctx = {
    PropertiesService: {getDocumentProperties: () => store, getScriptProperties: () => ({getProperty: () => null})},
    LockService: {getDocumentLock: () => ({tryLock: () => !lockFree, releaseLock: () => {}})},
    CacheService: {getUserCache: () => cacheOf(userCache, hooks), getDocumentCache: () => cacheOf(docCache, hooks)},
    SpreadsheetApp: {
      getActive: () => ({getId: () => 'sheet', getSpreadsheetTimeZone: () => 'Etc/UTC'}),
      flush: () => {},
    },
    Utilities: {
      getUuid: () => 'session-' + Math.random(),
      newBlob: b => ({getDataAsString: () => b}),
      base64DecodeWebSafe: s => Buffer.from(s, 'base64url').toString(),
      base64EncodeWebSafe: b => Buffer.from(b).toString('base64url'),
      computeDigest: (alg, s) => Array.from(Buffer.from(s)),
      DigestAlgorithm: {MD5: 'md5'},
      sleep: ms => sleeps.push(ms),
      formatDate: () => '00:00:00',
    },
    UrlFetchApp: {
      fetch: (url, opts) => {
        fetches.push({url, opts});
        const r = (respond && respond(url, opts || {}, ctx)) || {};
        const code = r.code || 200;
        const body = r.body === undefined ? {} : r.body;
        return {
          getResponseCode: () => code,
          getContentText: () => (typeof body === 'string' ? body : JSON.stringify(body)),
          getHeaders: () => r.headers || {},
        };
      },
    },
  };
  vm.createContext(ctx);
  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8'), ctx, {filename: f});
  }
  return {ctx, props, docCache, userCache, fetches, sleeps, hooks};
}

/** A signed-in prod session for account A; `valid` makes the access token usable. */
function seedSession(props, valid) {
  Object.assign(props, {
    GN_ACCESS_TOKEN: 'access-a1',
    GN_REFRESH_TOKEN: 'refresh-a',
    GN_EXPIRES_AT: valid ? String(Date.now() + 3600 * 1000) : '1',
    GN_USER: 'a@example.test',
    GN_SUBJECT: 'auth0|a',
    GN_SESSION_ID: 'session-a',
    GN_SESSION_ENV: 'prod',
  });
}

const idToken = (email, sub) => 'x.' + Buffer.from(JSON.stringify({email, sub})).toString('base64url') + '.y';

module.exports = {load, seedSession, idToken};

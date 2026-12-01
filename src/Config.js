/**
 * Environment configuration. This is the only place that names hosts or Auth0
 * clients.
 *
 * Only production is committed, and it is the default. A development
 * deployment defines its own environment in src/Config.local.js, which git
 * ignores but clasp pushes:
 *
 *   var GN_LOCAL_ENVIRONMENTS_ = {
 *     dev: {authDomain: 'https://…', audience: 'https://…', apiBase: 'https://…', clientId: '…'},
 *   };
 *
 * and selects it with the script property GN_ENV (Apps Script editor >
 * Project Settings > Script Properties), e.g. GN_ENV = dev. The property
 * belongs to the script project, so it applies to everyone using that
 * deployment and cannot be changed from a spreadsheet. A local file cannot
 * replace production.
 *
 * Stored sessions are matched by environment name only. When an environment's
 * auth domain, audience, API or client ID changes, give it a new name, or the
 * old session's tokens would be sent to the new backend.
 *
 * The client ID is a public OAuth client (device flow, no secret).
 */
var GN_ENVIRONMENTS_ = {
  prod: {
    authDomain: 'https://auth.glassnode.com',
    audience: 'https://api.glassnode.com',
    apiBase: 'https://api.glassnode.com',
    clientId: 'cMsa6uNSkDw9aKTWeDeX9uwub9AB20Ay',
  },
};
var GN_DEFAULT_ENV_ = 'prod';
var GN_ENV_PROPERTY_ = 'GN_ENV';
var GN_SCOPE_ = 'openid profile email offline_access';
var GN_SOURCE_ = 'sheets-add-on';

var gnConfigCache_ = null;

/** The committed environments plus those from src/Config.local.js, if any. */
function gnEnvironments_() {
  var local = typeof GN_LOCAL_ENVIRONMENTS_ === 'undefined' ? null : GN_LOCAL_ENVIRONMENTS_;
  Object.keys(local || {}).forEach(function (name) {
    if (!GN_ENVIRONMENTS_[name]) GN_ENVIRONMENTS_[name] = local[name];
  });
  return GN_ENVIRONMENTS_;
}

/** The active environment's settings, plus its name as `env`. */
function gnConfig_() {
  if (gnConfigCache_) return gnConfigCache_;
  var requested = '';
  try {
    requested = PropertiesService.getScriptProperties().getProperty(GN_ENV_PROPERTY_) || '';
  } catch (e) {
    // Script properties are unavailable before the add-on is authorized.
  }
  var envs = gnEnvironments_();
  var env = gnPickEnvironment_(requested, Object.keys(envs), GN_DEFAULT_ENV_);
  var settings = envs[env];
  gnConfigCache_ = {
    env: env,
    authDomain: settings.authDomain,
    audience: settings.audience,
    apiBase: settings.apiBase,
    clientId: settings.clientId,
    scope: GN_SCOPE_,
    source: GN_SOURCE_,
  };
  return gnConfigCache_;
}

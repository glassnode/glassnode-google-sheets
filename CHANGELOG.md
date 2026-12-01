# Changelog

All notable changes, newest first. Format: [Keep a Changelog](https://keepachangelog.com/),
versions: [Semantic Versioning](https://semver.org/).

## [0.3.0] - 2026-12-01

### Added

- The sidebar shows which release the add-on runs (`v<version> · <commit>`), or
  "development build".
- `scripts/release.sh` (`npm run release`) pushes a release tag from a clean checkout and
  records the tag and commit in the Apps Script project's version history. It replaces
  `npm run push`.

### Changed

- CI runs on Ubuntu 24.04 with Node.js 26.13.1, pinned in `.nvmrc` (was the floating
  `ubuntu-latest` and Node 22).

### Fixed

- **Refresh all formulas** re-enters every formula even when it fails midway.
- A rate limit reported with a reset of 0 waits at least a second before retrying.
- After a failed token refresh, cells wait 30 seconds before calling Auth0 again.
- A cache write error no longer fails a formula.
- A formula whose session was replaced by another account mid-request asks for
  a retry instead of mixing the two sessions.
- `pick=constructor` and similar names report the field as not found.
- Dates before 1970 and out-of-range serial numbers are refused.

### Security

- Only production is committed. The development environment's hosts and Auth0 client are
  gone from `src/Config.js`, the manifest's URL allow-list and the docs; a development
  deployment defines its environment in a git-ignored `src/Config.local.js`. A local file
  cannot replace production.
- The response cache key and the access token come from the same read of the
  session, so a sign-in by another account mid-request cannot file one account's
  data under the other's session.
- Every write to the stored session takes the document lock. Sign-in and
  sign-out ask to try again when it is busy; a refresh without the lock serves
  its formula but is not stored. Writes can no longer interleave.
- Sign-out reports when Auth0 did not confirm the revocation.
- Signing in with a different account (by Auth0 subject) revokes the previous
  account's refresh token. A session that Auth0 issued but that could not be
  saved is revoked.
- A session left by another environment is revoked at its own tenant and
  cleared.
- The sign-in link must be https on the configured Auth0 host; the sign-in tab
  opens without a reference back to the sidebar.
- `api_key` is refused in any letter case, and `a`, `s` and `u` can no longer be
  overridden by a parameter.

## [0.2.0] - 2026-11-16

### Added

- Environments: `src/Config.js` defines `prod` and `dev`. A deployment opts in to dev with
  the script property `GN_ENV=dev`; an unknown value is an error. The sidebar shows the
  environment when it is not production.

### Changed

- Production (`auth.glassnode.com`, `api.glassnode.com`) is the default environment.
- A session is tied to the environment that issued it, so switching environments signs
  the spreadsheet out.

## [0.1.1] - 2026-11-11

### Fixed

- `GN_METRIC` accepts only plain metric paths (letters, digits, `_` and `-` between
  slashes).
- A token refresh that finishes after a sign-out or a new sign-in no longer writes over
  that newer state. Sign-in and sign-out take the same lock as the refresh.

## [0.1.0] - 2026-11-10

### Added

- `GN_ASSETS` and `GN_METRIC` custom functions.
- Sign-in with the OAuth 2.0 device authorization flow, one session per spreadsheet.
- Sidebar and menu with **Refresh all formulas** and **Retry failed formulas**.
- Response caching, merging of identical requests and rate-limit handling.

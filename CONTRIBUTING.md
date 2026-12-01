# Contributing

## Contents

- [Build and test](#build-and-test)
- [Running it in a spreadsheet](#running-it-in-a-spreadsheet)
- [Commit messages](#commit-messages)
- [Making a change](#making-a-change)
- [Releasing](#releasing)

## Build and test

Requirements: Node.js 26.13.1, the version in `.nvmrc` that CI also uses (`nvm use` picks it up).
There is nothing to install.

```bash
npm run lint   # syntax check of every file in src/ and test/
npm test       # unit tests for src/Lib.js and the session handling in src/Auth.js
```

The file layout and code conventions are in
[README.md → Development](README.md#development).

## Running it in a spreadsheet

You need [`clasp`](https://github.com/google/clasp), logged in with a Google account that
can edit the Apps Script project.

```bash
clasp push     # upload src/ to the Apps Script project in .clasp.json
```

Push a working copy only to a development project. The production project gets releases
only, through `scripts/release.sh` (see [Releasing](#releasing)). The sidebar shows
"development build" for a working-copy push and the tag and commit for a release.

`.clasp.json` names the Apps Script project to push to. It isn't committed: copy
`.clasp.json.example` to `.clasp.json` and fill in the project's script ID and its
spreadsheet's ID (ask a code owner for the shared development project). To work on your own
copy instead, run `clasp create-script --type sheets --rootDir src` (clasp 3; clasp 2:
`clasp create`), which writes
`.clasp.json`, and restore `src/appsscript.json` afterwards, because `clasp` overwrites it.

The repository only knows production. To run against a development backend, ask a code
owner for its settings, then in your working copy only:

1. Create `src/Config.local.js` (git-ignored; `clasp push` uploads it) defining
   `GN_LOCAL_ENVIRONMENTS_`, as shown at the top of `src/Config.js`.
2. Add that environment's auth and API hosts to `urlFetchWhitelist` in
   `src/appsscript.json`. Don't commit this: a test fails when the allow-list holds hosts
   other than production's.
3. Set the script property `GN_ENV` to the environment's name in the Apps Script project.

A stored session is matched by environment name only. If you point a name at a different
backend (auth domain, audience, API or client ID), use a new name, or signed-in spreadsheets
would send their old tokens to the new backend.

## Commit messages

Follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/):
`<type>(<optional scope>): <summary>`, e.g. `fix(api): wait for the rate-limit reset`. Types:
`feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `ci`, `chore`. A breaking change adds `!`
(`feat!: …`) or a `BREAKING CHANGE:` footer. The version bump: breaking major, `feat` minor,
any other change to the add-on patch. The PR title follows the same format.

## Making a change

1. Open a PR against `main`. CI must pass.
2. For a change to the add-on itself (anything in `src/`), add a line under
   `## [Unreleased]` at the top of [CHANGELOG.md](CHANGELOG.md), with security fixes under
   **Security**. Don't bump the version; the release PR does.
3. A code owner approves and merges.

## Releasing

No tag, no deploy: the production Apps Script project runs only a `v<version>` tag on
`main`, pushed from a clean checkout of that tag.

1. Open a release PR: bump `version` in `package.json` (semantic versioning: breaking
   major, `feat` minor, anything else patch) and turn `## [Unreleased]` in `CHANGELOG.md`
   into `## [<version>] - <date>`. Merge it.
2. A code owner with the Maintain or Admin role tags the squash commit on `main` and pushes
   the tag. Tags aren't moved afterwards; a fix ships as a new version.
   ```bash
   git switch main && git pull
   git tag -a v<version> -m "v<version>" && git push origin v<version>
   ```
3. A maintainer with edit access to the production Apps Script project pushes the tag,
   with `.clasp.json` naming that project and [`clasp`](https://github.com/google/clasp)
   logged in:
   ```bash
   git switch --detach v<version>
   npm run release
   ```
   `scripts/release.sh` (clasp 2 or 3) checks before it uploads anything: HEAD must be
   the annotated tag `v<version>` that `package.json` names, published on `origin` and on
   `origin/main`, in a clean checkout with no local files in `src/` (such as
   `src/Config.local.js`). It uploads the tagged commit's own `src/` files (not the working
   tree) plus a generated `Build.js` with the tag and commit, using `clasp push --force`.
   It reads the project back with `clasp pull` and checks that it matches, because some
   clasp versions report a rejected upload as success. Only then does it record an Apps
   Script version described as `v<version> <commit>`, so the project's version history
   says what was deployed.

   The project runs the new code as soon as the push finishes. If the read-back fails or
   doesn't match, the script records nothing: fix the cause shown in the clasp output and
   run `npm run release` again until it passes. Never record a version by hand for an
   upload that wasn't verified. Only when the read-back matched and recording the version
   failed, check the project's version history (the service may have recorded it anyway)
   and, if it's missing, run the command the script prints.
4. Open a spreadsheet that uses the add-on: the sidebar shows `v<version> · <commit>`.
   Smoke-test sign-in and a formula.
5. Create the GitHub Release for the tag, with the `CHANGELOG.md` section as its notes.

The add-on is not published to the Google Workspace Marketplace yet; spreadsheets that use
the production project get a release as soon as the push in step 3 finishes. Release one
version at a time: the script doesn't guard against two maintainers pushing at once.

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
copy instead, run `clasp create-script --type sheets --rootDir src`, which writes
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
   `scripts/release.sh` refuses anything but a clean checkout of a release tag that is on
   `origin/main` and matches `package.json`, including a local `src/Config.local.js`. It
   uploads a copy of `src/` with a generated `Build.js` (tag and commit) and records an
   Apps Script version named `v<version> <commit>`, so the project's version history says
   what was deployed.
4. Open a spreadsheet that uses the add-on: the sidebar shows `v<version> · <commit>`.
   Smoke-test sign-in and a formula.
5. Create the GitHub Release for the tag, with the `CHANGELOG.md` section as its notes.

The add-on is not published to the Google Workspace Marketplace yet; spreadsheets bound to
the production project get a release as soon as step 3 finishes.

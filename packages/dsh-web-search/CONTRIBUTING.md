# Contributing

## Scope

Keep the native search and fetch providers independently selectable.
Installing the package must preserve the user's existing choices. Native web skills
should respect those choices. All skills and managed servers must unload
with the plugin. CI tests the same tarball on Harness `0.3.0-rc.2`,
`0.3.0-rc.3` and `0.4.0-rc.2`.
Before widening the range, add the new host to CI, verify the packed profile
and check any peer warnings against the versions supplied by Harness.

## Set up

Prerequisites are Node.js `^24.22.3 || >=26.13.1` and Corepack. Run these
commands from the monorepo root. The repository pins the pnpm version.

```sh
corepack enable
pnpm install --frozen-lockfile
```

Run the complete keyless validation suite:

```sh
pnpm --filter @parallel-web/dsh-web-search check
```

`check` performs strict type checking, linting, deterministic tests, the
ESM/type build, manifest validation, and a package-content allowlist check.

`pnpm audit --prod` is monorepo-wide even when pnpm receives a workspace
filter. Run it separately and inspect whether any reported dependency path
starts with `packages__dsh-web-search>`; unrelated advisories in
another workspace package do not make this package's keyless suite fail.

## Verify the packed artifact

Create one fresh tarball and verify its exact contents:

```sh
PACK_DIR="$(mktemp -d)"
pnpm --dir packages/dsh-web-search pack --pack-destination "$PACK_DIR"
PACK_TGZ="$(find "$PACK_DIR" -name '*.tgz' -print -quit)"
node packages/dsh-web-search/scripts/verify-packed-artifact.mjs --tarball "$PACK_TGZ"
```

Use a disposable DSH home to prove the complete install lifecycle:

```sh
REVIEW_DSH_HOME="$(mktemp -d)"
DSH_HOME="$REVIEW_DSH_HOME" pnpm --dir packages/dsh-web-search exec dsh --profile web --dump-config > "$REVIEW_DSH_HOME/before.yml"
DSH_HOME="$REVIEW_DSH_HOME" pnpm --dir packages/dsh-web-search exec dsh plugin --profile web add "$PACK_TGZ"
DSH_HOME="$REVIEW_DSH_HOME" pnpm --dir packages/dsh-web-search exec dsh --profile web --dump-config > "$REVIEW_DSH_HOME/after.yml"
PACKAGE_VERSION="$(node -p "require('./packages/dsh-web-search/package.json').version")"
node packages/dsh-web-search/scripts/verify-packed-profile.mjs \
  --dsh-home "$REVIEW_DSH_HOME" \
  --expected-version "$PACKAGE_VERSION"
DSH_HOME="$REVIEW_DSH_HOME" pnpm --dir packages/dsh-web-search exec dsh plugin --profile web remove @parallel-web/dsh-web-search
DSH_HOME="$REVIEW_DSH_HOME" pnpm --dir packages/dsh-web-search exec dsh --profile web --dump-config > "$REVIEW_DSH_HOME/removed.yml"
node packages/dsh-web-search/scripts/verify-profile-overlay.mjs \
  --before "$REVIEW_DSH_HOME/before.yml" \
  --after "$REVIEW_DSH_HOME/after.yml" \
  --removed "$REVIEW_DSH_HOME/removed.yml"
```

The packed-profile check uses the Harness resolver to load the actual
tarball against the installed Host. It checks registration, cancellation
and disposal. The overlay check ensures the rest of the profile stays intact.

## Verify the native Android panel

1. Start the local engine in DSH Go 2.3.3 and note the current web providers.
   Import the tarball from Downloads in **Settings → Plugins → Import from local file**.
   Check the installed version. If DSH Go keeps an earlier local build, uninstall
   that test build and import again. Use a disposable profile for this check.
2. Open **All features → Set up Parallel**. Verify the existing providers,
   choose **Use for search** and check that Fetch stayed unchanged.
3. While signed out, tap **Test search**. Check the source URL, then use
   **Open guide** to verify the Parallel MCP Server page in the browser.
4. Force-stop DSH Go, reopen it and start the engine. Verify Search still
   uses Parallel, then tap **Undo** and check both initial values. Repeat
   with **Use for fetch** and **Use for both**, undoing each change.

## Live end-to-end test

These tests are opt-in. Set `DEEPSEEK_API_KEY` in your environment for a
live model call. The Harness test creates a temporary headless profile and
workspace, installs the local tarball, selects the providers and checks
both tool results and the final answer for source evidence. Model usage may
incur charges. The authenticated run also requires `PARALLEL_API_KEY` and
uses paid Parallel Search and Extract.

```sh
pnpm --filter @parallel-web/dsh-web-search test:harness --tarball "$PACK_TGZ"
pnpm --filter @parallel-web/dsh-web-search test:harness --tarball "$PACK_TGZ" --keyed
```

Run `pnpm --filter @parallel-web/dsh-web-search test:e2e` for a single
authenticated Search API request without a live model. Inspect the
failure before repeating a live test. Respect rate-limit reset times.

## Verify account access in an isolated Web or Desktop profile

Check that the free loader exposes seven tools before login. Connect a
test account, check all twelve tools and verify that native requests
use the same account after token refresh. Sign out and check that the
free catalog returns. Repeat with an API key. Check the approval UI
for monitor creation, cancellation and feedback with a local fixture.
Use disposable test data and avoid sending test feedback or leaving
monitors running on a real account.

## Secrets and public artifacts

- Never commit API keys, tokens, `.env` files, request headers, or raw live API
  responses.
- Use obvious sentinel values and `.test` or loopback hosts in deterministic
  tests.
- Do not add local absolute paths, private repository facts, or planning
  artifacts to source, documentation, fixtures, logs, or package contents.
- Inspect `pnpm pack --dry-run` before release. Only the files listed in
  `package.json` may ship.
- Use `PARALLEL_LOG=info`, not `debug`, for routine endpoint/status evidence,
  and review logs before sharing them.

## Pull requests

Keep changes narrow and include the focused tests that prove the changed
contract. Before requesting review, run the keyless suite and packed
install/remove workflow above, then review the monorepo-wide production audit
by dependency path. State explicitly if the live test was not run and why.

For help, contact [support@parallel.ai](mailto:support@parallel.ai).

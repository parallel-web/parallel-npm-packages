---
name: e2e-opencode
description: "Run the live OpenCode v2 e2e test for @parallel-web/opencode-plugin: load the plugin in the real opencode CLI, log in with Parallel OAuth (magic link), and run parallel-search and parallel-fetch. Use after any change to packages/opencode-plugin, packages/parallel-oauth, or an OpenCode upgrade."
---

# OpenCode plugin e2e

The test is `packages/opencode-plugin/e2e/opencode.e2e.ts`. It runs in a
fresh temporary HOME, so it never touches your own OpenCode login.

It checks four things:

1. The `opencode` CLI on PATH is v2.
2. `opencode auth login parallel` completes and stores the login.
3. A model run calls `parallel-search` and `parallel-fetch`, and both return
   live Parallel results. In OAuth mode `PARALLEL_API_KEY` is removed from the
   environment, so the stored login must work.
4. OAuth mode only: after it sets the stored token's `expires` in the past,
   `parallel-search` still works, the access token changed, and the rotated
   refresh token was saved. OpenCode v2 keeps the login in the `credential`
   table of `$XDG_DATA_HOME/opencode/opencode.db`.

## Requirements

- OpenCode v2: `npm i -g @opencode/cli` (or set `OPENCODE_BIN`).
- A model key for the run. The default model is `openai/gpt-5.4-mini`, so set
  `OPENAI_API_KEY`. Use `OPENCODE_E2E_MODEL=<provider/model>` for another model.
- For automatic login: a checkout of `shapleyai/code` (default `~/repos/code`,
  or set `PLATFORM_LOGIN_DIR`), `uv`, Chrome with CDP on
  `http://localhost:29229`, and the test account variables
  `FASTMAIL_TEST_EMAIL` and `FASTMAIL_API_TOKEN`. See the `platform-login`
  skill in `shapleyai/code`. Bind secrets through the environment only.

## Run

From `packages/opencode-plugin`:

```bash
pnpm test:e2e
```

This builds the plugin, then runs the test. A pass takes about 40 seconds and
ends with `Tests  4 passed (4)`.

Options:

| Variable | Effect |
| --- | --- |
| `OPENCODE_E2E_AUTH=api-key` | Skip login and use `PARALLEL_API_KEY`. |
| `OPENCODE_E2E_MANUAL_LOGIN=1` | Print the login URL and wait for you to approve it in a browser. |
| `OPENCODE_BIN` | Path to the `opencode` binary. |
| `OPENCODE_E2E_MODEL` | Model for the run, as `provider/model`. |

## When it fails

- `auth login exited ... before the URL`: the plugin did not load or did not
  register the `parallel` integration. Run
  `opencode run --standalone --print-logs ...` in a project whose
  `opencode.json` is `{"plugins": ["<path to packages/opencode-plugin>"]}`
  and read the plugin warnings. OpenCode v2 needs a package directory, not a
  file path.
- `platform_login.py` prints `{"ok": false, "stage": ...}`: the platform
  sign-in page changed. Fix the script in `shapleyai/code`.
- A tool event is missing: the model did not call the tool. Run again. If it
  keeps failing, check the tool names in `opencode debug` output.

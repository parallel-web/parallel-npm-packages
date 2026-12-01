---
name: e2e-pi
description: "Run the live Pi extension e2e: log in with Parallel OAuth, check refresh-token rotation, and exercise Search, Extract, and Research through the real Pi CLI."
---

# Pi extension e2e

The test builds the local extension and runs the Pi CLI installed by the
workspace. It checks every registered tool and command: OAuth sign-in with
`/login parallel`, status with `/parallel-login`, Search after forced expiry
and token rotation, Extract, and low-effort Research.

## Requirements

- Linux with Node, pnpm, and util-linux `script`. Run
  `pnpm install --frozen-lockfile` from the workspace root first.
- A checkout of `shapleyai/code` (default `~/repos/code`; override with
  `PLATFORM_LOGIN_DIR`) with `uv` and headless Chromium. From that checkout,
  run `uv run --locked playwright install chromium`. See its `platform-login`
  skill for the dedicated test account.
- Bind `FASTMAIL_TEST_EMAIL`, `FASTMAIL_API_TOKEN`, and `OPENAI_API_KEY` through
  the environment only. The default tool model is `openai/gpt-4o-mini`;
  `PI_E2E_MODEL` can select another OpenAI model.

## Run

From `packages/pi-extension`:

```bash
pnpm test:e2e
```

The build and registration probe receive no credentials. The model key is
only passed to Pi for tool calls. The test removes temporary Pi OAuth storage
and does not print raw child output, auth JSON, or callback URLs. A scratch
home is not a sandbox; run unreviewed checkouts isolated from host credentials.

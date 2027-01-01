# @parallel-web/opencode-plugin

OpenCode v2 plugin that adds `parallel-search` and `parallel-fetch` tools powered by [Parallel Web](https://parallel.ai)'s Search and Extract APIs.

Search defaults to [fast mode](https://docs.parallel.ai/search/modes). Set `mode` to `turbo`, `basic`, or `advanced` for a different latency and quality tradeoff. Earlier versions used `advanced`.

To read a result, pass its URL, the search queries, and the response’s `session_id` to `parallel-fetch`. Omit `session_id` when starting a new task.

## Installation
### 1. Add the plugin to your OpenCode config

```json
{
  "plugins": ["@parallel-web/opencode-plugin"]
}
```

This plugin needs OpenCode v2 (`@opencode/cli`).

### 2. Authenticate

**Option A: Browser login (recommended)**

1. Run `opencode auth login parallel`
2. Select **"Login with Parallel (browser)"**
3. Complete authorization in your browser. OpenCode stores the OAuth credentials, and the plugin refreshes the access token when it expires.

Old API keys stored by OpenCode are ignored. Sign in again or set `PARALLEL_API_KEY`.

**Option B: Environment variable**

```bash
export PARALLEL_API_KEY=your_api_key
```

Get your API key at [platform.parallel.ai](https://platform.parallel.ai).

## Tools

| Tool              | Description                                         |
| ----------------- | --------------------------------------------------- |
| `parallel-search` | Web search with high-quality, LLM-optimized results |
| `parallel-fetch`  | Intelligent content extraction from any URL         |

### Example parallel-search

```
Search for the latest developments in AI safety research
```

### Example parallel-fetch

```
Fetch https://docs.parallel.ai/api-reference
```

## Local development

OpenCode v2 loads a local plugin from its package directory. Build the package,
then add the directory to your project's `opencode.json`:

```bash
# from the repo root
pnpm --filter @parallel-web/opencode-plugin build
```

```json
{
  "plugins": ["/path/to/parallel-npm-packages/packages/opencode-plugin"]
}
```

Restart `opencode` to load each new build.

Live e2e (login, search, extract): `pnpm test:e2e`. See [the e2e-opencode skill](../../.agents/skills/e2e-opencode/SKILL.md).

## License

MIT

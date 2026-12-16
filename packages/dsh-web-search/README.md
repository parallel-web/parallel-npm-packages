# Parallel for DeepSeek Harness

Search documentation, read pages and PDFs, compare options, research a decision
and monitor changes. Web and Desktop load Parallel’s unified MCP tools on demand.
You can also select Parallel independently for the native `web_search` and
`web_fetch` tools.

[简体中文](docs/start.zh.md) · [Parallel MCP](https://docs.parallel.ai/integrations/mcp/quickstart)

## Try the local build

This checkout targets **DeepSeek Harness 0.3.0-rc.2**. The package version
printed on a local build may also exist on npm. Use your freshly built tarball
for these tests. The older registry build has different requirements and features.

Use Node.js `^24.22.3 || >=26.13.1`, the repository's pinned pnpm, and a
configured model in Harness. From the monorepo root, run

```sh
corepack enable
pnpm install --frozen-lockfile --filter @parallel-web/dsh-web-search...
pack_dir="$(mktemp -d)"
pnpm --dir packages/dsh-web-search pack --pack-destination "$pack_dir"
ls "$pack_dir"/*.tgz
```

In **Plugins → Add plugin**, enter the absolute path to the local `.tgz`.
For the Web profile you can also run

```sh
npx --yes @deepseek-ai/dsh@0.3.0-rc.2 plugin --profile web add "$pack_dir"/*.tgz
npx --yes @deepseek-ai/dsh@0.3.0-rc.2 web
```

Type **/parallel-setup both** in a chat to select both providers. Use **/parallel-setup search**
or **/parallel-setup fetch** to change just one. **/parallel-setup status** shows the current choices.
These commands apply to the current profile.

Alternatively, in **Plugins → Web search and fetch**, choose **Parallel** for search, fetch
or both, then **Save**. A fresh install leaves existing provider settings
alone. After upgrading a previous version, recheck the selections. If you
use another plugin for search, leave its search provider selected. Disable
any competing plugin's forced provider takeover if it overrides your choice.

### Try it

- Can I use DeepSeek Harness 0.3.0-rc.2 on Node 22? Find the official package manifest and cite the exact requirement.
- Verify this claim against original sources. Does installing a new search plugin always make it the default in Harness?
- 请阅读 https://orimi.com/pdf-test.pdf ，引用正文第一句话，并附上原文链接。
- Prepare a short research brief comparing how PostgreSQL and SQLite report inserted and updated rows. Reconcile the official docs.
- Watch the official SQLite releases for new versions once a day.

### Tools and skills

| Access | Tools available on demand |
| --- | --- |
| Free with limits | `web_search`, `web_fetch`, `image_search`, `web_decisions`, `find_verticals`, `search_vertical`, `send_feedback` |
| Additional account tools | `web_research`, `web_monitor_create`, `web_monitor_list`, `web_monitor_events`, `web_monitor_cancel` |

Harness shows a loader for the active catalog. It loads the server's
current schemas, including advanced options such as multi-URL fetch.
Selecting a different native provider leaves the Parallel MCP tools available.
The **parallel-check-docs** and **parallel-verify-claims** skills
respect your native provider selections. **parallel-research** and
**parallel-monitor** help with research briefs and recurring checks. The
model decides when to load a skill or tool. Inspect its steps and sources.

In custom hosts without the Harness MCP manager, the native providers and
two native web skills still work. Use Web or Desktop for the full experience.

### Headless

The default headless profile has native web providers and skills. To enable
the MCP catalog too, install the same tarball with `plugin --profile headless add`
and add these rows to `profiles/headless/cordis.patch.yml` if the manager
is absent. Use `PARALLEL_API_KEY` for account tools in this profile.

```yaml
- id: credentials
  disabled: false
- insert:
    - id: mcp-manager
      name: '@deepseek-ai/dsh-mcp-manager'
      inject: [credentials, mcpResources]
```

## Access and privacy

With no key, choose **Plugins → Parallel → Connect to Parallel** to sign in
using your browser, or skip this step to use free access. Harness manages
OAuth credentials, refresh and sign-out. Connecting applies account limits
and possible charges to both MCP tools and selected native providers.
Signing out removes the local grant and returns to free access.

Alternatively, set `PARALLEL_API_KEY` in the environment that launches
Harness. Restart after changing it. A key takes precedence over OAuth
and enables the full catalog. Native operations then use the Search and
Extract APIs. Account usage can incur charges. Model usage is separate.
Authenticated failures are never retried anonymously.

Harness asks before creating or permanently cancelling a monitor and
before sending feedback to Parallel. Confirm the query, schedule or
monitor ID first. **Monitors keep running after sign-out or uninstall.**
Cancel unwanted monitors before disconnecting.

Selected tools send public queries, URLs or task inputs to Parallel.
The providers send search terms or public URLs to Parallel with a random
session identifier shared by both providers for the plugin instance.
Harness may split one search into multiple queries. The plugin never sends
the full conversation on its own. Keep sensitive details out of queries
and URLs. Fetch strips fragments and blocks non-HTTP URLs, local addresses,
embedded credentials and common signed query parameters. These checks
cannot identify every secret. Use the built-in Direct fetch provider for
private pages. The service may return cached text. A successful fetch
reports HTTP 200 for extraction, which does not establish a live origin
status. The plugin caps the returned text at 100,000 characters.

Native requests use fixed endpoints at `https://mcp.parallel.ai/mcp` and
`https://api.parallel.ai`. The plugin ignores `PARALLEL_BASE_URL`, rejects
transport redirects and does not retry failed requests automatically.
If you reach a limit, try again later or configure authenticated access.

## Optional search settings

In your profile's `cordis.patch.yml`, add a row to its YAML list. The
following example ignores a key in the launch environment. The plugin
uses an active OAuth connection when present and free access otherwise.

```yaml
- id: web-search-parallel
  config:
    apiKey: ''
    maxCharsTotal: 12000
    maxCharsPerResult: 2000
```

Omit `apiKey` to use the environment. Keep secrets out of readable profile
files. The default search excerpt budget is 25,000 characters. With a key,
`mode` accepts `turbo`, `basic` or `advanced`. Without a key the plugin
applies the excerpt limits locally.

## Remove

In **Web search and fetch**, first change each selected Parallel provider
back to the previous choice and save. A missing provider can remain pinned
after uninstall. Then remove the plugin in **Plugins** or run

```sh
npx --yes @deepseek-ai/dsh@0.3.0-rc.2 plugin --profile web remove @parallel-web/dsh-web-search
```

See [Contributing](CONTRIBUTING.md) for verification steps and [Security](SECURITY.md)
to report an issue. For help, contact [support@parallel.ai](mailto:support@parallel.ai).

# Parallel MCP for stdio clients

Give a local MCP client two tools. Use `web_search` to find sources and `web_fetch` to read selected URLs. The server forwards queries and URLs to Parallel over HTTPS. You can [connect directly](https://docs.parallel.ai/integrations/mcp/quickstart) if your client supports Streamable HTTP.

## Connect a client

Once the package is published, use `npx` as the command and `["--yes", "@parallel-web/mcp"]` as its arguments. To try the bridge before publication, build it locally.

Use Node.js 22.13 or later. From the repository root, run `pnpm install --frozen-lockfile` and `pnpm --filter @parallel-web/mcp build`. Replace the path in your client configuration with the absolute path to the built file.

```json
{
  "mcpServers": {
    "parallel": {
      "command": "node",
      "args": ["/path/to/parallel-npm-packages/packages/mcp/dist/index.js"]
    }
  }
}
```

Restart the client and ask it to find and read PEP 723, then cite the lines that delimit script metadata. No Parallel key is required. Anonymous calls use `fast` mode at lower limits.

For higher limits, set `PARALLEL_API_KEY` in the server process environment through your client’s secret settings. Authenticated calls use your Parallel account. Keep credentials out of command arguments.

## Test a local package

```bash
pnpm --dir packages/mcp pack --pack-destination "$PWD"
npx --yes --package="$PWD/parallel-web-mcp-0.1.0.tgz" parallel-mcp --version
```

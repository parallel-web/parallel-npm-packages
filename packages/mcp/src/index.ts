#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createBridge, remoteTransport } from './server.js';
import { version } from '../package.json';

async function main() {
  if (process.argv[2] === '--version') {
    console.log(version);
    return;
  }
  if (process.argv.length > 2) {
    console.error(
      'Usage: parallel-mcp [--version] (optional environment variable: PARALLEL_API_KEY)'
    );
    process.exitCode = process.argv[2] === '--help' ? 0 : 1;
    return;
  }
  const server = await createBridge(
    remoteTransport(process.env.PARALLEL_API_KEY)
  );
  process.stdin.once('end', () => {
    void server.close();
  });
  await server.connect(new StdioServerTransport());
}

main().catch(() => {
  console.error(
    'Could not start Parallel MCP. Check the network and PARALLEL_API_KEY if set.'
  );
  process.exitCode = 1;
});

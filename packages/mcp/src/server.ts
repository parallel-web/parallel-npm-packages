import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  CallToolResultSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import { name, version } from '../package.json';

const identity = { name, version };
const tools = new Set(['web_search', 'web_fetch']);
const url = 'https://mcp.parallel.ai/mcp?tools=web_search,web_fetch';

export function remoteTransport(apiKey?: string) {
  return new StreamableHTTPClientTransport(new URL(url), {
    requestInit: {
      redirect: 'error',
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
    },
  });
}

export async function createBridge(transport: Transport) {
  const remote = new Client(identity);
  const server = new Server(identity, { capabilities: { tools: {} } });
  await remote.connect(transport);
  server.onclose = () => {
    void remote.close();
  };

  server.setRequestHandler(
    ListToolsRequestSchema,
    async ({ params }, { signal }) => {
      const page = await remote.listTools(
        { cursor: params?.cursor },
        { signal }
      );
      return {
        tools: page.tools.filter((tool) => tools.has(tool.name)),
        nextCursor: page.nextCursor,
      };
    }
  );

  server.setRequestHandler(
    CallToolRequestSchema,
    async ({ params }, { signal }) => {
      if (!tools.has(params.name)) {
        throw new McpError(
          ErrorCode.InvalidParams,
          'Expected web_search or web_fetch'
        );
      }
      // Keep client-specific metadata local to the stdio connection.
      return remote.callTool(
        { name: params.name, arguments: params.arguments },
        CallToolResultSchema,
        { signal }
      );
    }
  );
  return server;
}

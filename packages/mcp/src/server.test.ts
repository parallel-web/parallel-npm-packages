import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { createBridge, remoteTransport } from './server.js';

describe('Parallel stdio bridge', () => {
  it('lists and calls only Search and Fetch and preserves structured results', async () => {
    const [remote, upstream] = InMemoryTransport.createLinkedPair();
    const [local, downstream] = InMemoryTransport.createLinkedPair();
    const origin = new Server(
      { name: 'upstream', version: '1' },
      { capabilities: { tools: {} } }
    );
    origin.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: ['web_search', 'web_fetch', 'other'].map((name) => ({
        name,
        inputSchema: { type: 'object' as const },
      })),
    }));
    const calls: string[] = [];
    origin.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      calls.push(params.name);
      return {
        content: [{ type: 'text' as const, text: 'ok' }],
        structuredContent: { args: params.arguments },
        isError: params.name === 'web_fetch',
      };
    });
    await origin.connect(upstream);
    const bridge = await createBridge(remote);
    await bridge.connect(local);
    const client = new Client({ name: 'downstream', version: '1' });
    await client.connect(downstream);
    try {
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual([
        'web_search',
        'web_fetch',
      ]);
      const args = { objective: 'Find the text', search_queries: ['PEP 723'] };
      const result = await client.callTool({
        name: 'web_search',
        arguments: args,
      });
      expect(result.structuredContent).toEqual({ args });
      expect(
        (await client.callTool({ name: 'web_fetch', arguments: { urls: [] } }))
          .isError
      ).toBe(true);
      await expect(client.callTool({ name: 'other' })).rejects.toThrow(
        'Expected web_search or web_fetch'
      );
      expect(calls).toEqual(['web_search', 'web_fetch']);
    } finally {
      await client.close();
      await bridge.close();
      await origin.close();
    }
  });

  it.each([undefined, 'example'])(
    'sends credentials only when configured',
    async (key) => {
      const fetch = vi.fn(
        async () => new Response('unavailable', { status: 503 })
      );
      vi.stubGlobal('fetch', fetch);
      const transport = remoteTransport(key);
      try {
        await transport.start();
        await expect(
          transport.send({ jsonrpc: '2.0', method: 'ping', id: 1 })
        ).rejects.toThrow();
        const [endpoint, options] = fetch.mock.calls[0] as unknown as [
          URL,
          RequestInit,
        ];
        expect(String(endpoint)).toBe(
          'https://mcp.parallel.ai/mcp?tools=web_search,web_fetch'
        );
        expect(new Headers(options.headers).get('authorization')).toBe(
          key ? 'Bearer example' : null
        );
        expect(options.redirect).toBe('error');
      } finally {
        vi.unstubAllGlobals();
        await transport.close();
      }
    }
  );
});

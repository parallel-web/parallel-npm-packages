import type { LookupAddress } from 'node:dns';
import { Context } from '@deepseek-ai/cordis';
import SkillRegistry from '@deepseek-ai/dsh-skill';
import WebRuntime from '@deepseek-ai/dsh-web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_FETCH_CHARS,
  mapFetchResponse,
  ParallelFetchProvider,
  publicUrl,
} from '../src/fetch.ts';
import * as plugin from '../src/index.ts';
import { USER_AGENT } from '../src/transport.ts';

const lookup = vi.hoisted(() =>
  vi.fn<(host: string, options: { all: true }) => Promise<LookupAddress[]>>()
);
vi.mock('node:dns/promises', () => ({ lookup }));

const url = 'https://example.test/guide.pdf';
const page = { results: [{ url, full_content: 'Guide body' }], errors: [] };
const mcp = (value: unknown) =>
  Response.json({
    jsonrpc: '2.0',
    id: 1,
    result: { structuredContent: value },
  });

beforeEach(() => {
  lookup.mockResolvedValue([{ family: 4, address: '1.1.1.1' }]);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe('public pages only', () => {
  it.each([
    'http://127.1/',
    'http://[::1]/',
    'http://[::ffff:10.0.1.1]/',
    'http://100.64.0.1/',
    'https://0xa9fea9fe/',
    'http://printer/',
    'https://vault.local./',
    'https://localhost:4000/',
    'file:///etc/hosts',
    'http://user:pass@example.test/',
    url + '?access_token=hidden',
    url + '?X-Amz-Signature=hidden',
    url + '?api_key=hidden',
  ])('blocks %s before any request', async (input) => {
    const send = vi.spyOn(globalThis, 'fetch');
    await expect(
      new ParallelFetchProvider('', 's').fetch({ url: input })
    ).rejects.toMatchObject({ code: 'WEB_BLOCKED_URL' });
    expect(lookup).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
  it('rejects any private address and unresolved hosts', async () => {
    lookup
      .mockResolvedValueOnce([
        { family: 4, address: '1.1.1.1' },
        { family: 6, address: 'fd00::1' },
      ])
      .mockRejectedValueOnce(new Error('DNS failure'));
    await expect(publicUrl(url)).rejects.toMatchObject({
      code: 'WEB_BLOCKED_URL',
    });
    await expect(publicUrl(url)).rejects.toMatchObject({
      code: 'WEB_FETCH_DNS_FAILED',
    });
    await expect(publicUrl('broken')).rejects.toMatchObject({
      code: 'WEB_INVALID_URL',
    });
  });
  it('strips fragments but keeps public query parameters', async () => {
    expect(await publicUrl(url + '?v=1#section')).toBe(url + '?v=1');
  });
});

describe('reading one URL', () => {
  it('shares the session identifier and attribution across the two native tools', async () => {
    const send = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(mcp({ results: [] }))
      .mockResolvedValueOnce(mcp(page));
    const ctx = new Context();
    await ctx.plugin(WebRuntime, {
      searchProvider: 'parallel',
      fetchProvider: 'parallel',
    });
    await ctx.plugin(plugin, { apiKey: '' });
    await ctx.web.search({ query: 'docs' });
    expect(await ctx.web.fetch({ url })).toEqual({
      url,
      statusCode: 200,
      body: { kind: 'text', content: 'Guide body' },
      truncated: false,
    });
    expect(send).toHaveBeenCalledTimes(2);
    const sessionId = JSON.parse(send.mock.calls[0]![1]?.body as string).params
      .arguments.session_id;
    const [endpoint, init] = send.mock.calls[1]!;
    expect(endpoint).toBe('https://mcp.parallel.ai/mcp');
    expect(init?.redirect).toBe('error');
    const headers = new Headers(init?.headers);
    expect(headers.get('x-parallel-session-id')).toBe(sessionId);
    expect(headers.get('user-agent')).toBe(USER_AGENT);
    expect(headers.has('authorization')).toBe(false);
    expect(headers.has('x-api-key')).toBe(false);
    expect(JSON.parse(init?.body as string).params).toEqual({
      name: 'web_fetch',
      arguments: { urls: [url], full_content: true },
    });
    await ctx.fiber.dispose();
  });
  it('maps an SSE result and reports actual clipping', async () => {
    const payload = {
      jsonrpc: '2.0',
      id: 1,
      result: {
        structuredContent: {
          results: [{ url, full_content: 'x'.repeat(MAX_FETCH_CHARS + 1) }],
        },
      },
    };
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('data: ' + JSON.stringify(payload) + '\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      })
    );
    const result = await new ParallelFetchProvider('', 's').fetch({ url });
    expect(result.body.content).toHaveLength(MAX_FETCH_CHARS);
    expect(result.truncated).toBe(true);
  });
  it.each([
    {},
    { results: [] },
    { results: [{ full_content: '  ' }] },
    { results: [{ excerpts: ['short'] }] },
    { ...page, errors: [{ url }] },
  ])('rejects incomplete results %j', (value) => {
    expect(() => mapFetchResponse(value, url)).toThrow();
  });
  it('uses Extract at the fixed origin with no fallback after key failure', async () => {
    const send = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        Response.json({ message: 'key rejected' }, { status: 401 })
      );
    const provider = new ParallelFetchProvider(
      'parallel_test_fetch',
      'session1'
    );
    await expect(provider.fetch({ url })).rejects.toMatchObject({
      code: 'WEB_PROVIDER_ERROR',
    });
    expect(send).toHaveBeenCalledTimes(1);
    const [endpoint, init] = send.mock.calls[0]!;
    expect(String(endpoint)).toBe('https://api.parallel.ai/v1/extract');
    expect(init?.redirect).toBe('error');
    const headers = new Headers(init?.headers);
    expect(headers.get('x-api-key')).toBe('parallel_test_fetch');
    expect(headers.get('user-agent')).toBe(USER_AGENT);
    expect(JSON.parse(init?.body as string)).toMatchObject({
      urls: [url],
      session_id: 'session1',
      advanced_settings: {
        full_content: { max_chars_per_result: MAX_FETCH_CHARS + 1 },
      },
    });
  });
  it('reports throttling, with one attempt and no change of billing path', async () => {
    const send = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(null, { status: 429, headers: { 'retry-after': '812' } })
      );
    await expect(
      new ParallelFetchProvider('', 's').fetch({ url })
    ).rejects.toThrow(/429.*Retry after 812 seconds/);
    expect(send).toHaveBeenCalledOnce();
  });
  it('cancels before dispatch, including after DNS resolution', async () => {
    const send = vi.spyOn(globalThis, 'fetch');
    const provider = new ParallelFetchProvider('', 's');
    await expect(
      provider.fetch({ url }, AbortSignal.abort())
    ).rejects.toMatchObject({ code: 'WEB_ABORTED' });
    const controller = new AbortController();
    const pending = provider.fetch({ url }, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'WEB_ABORTED' });
    expect(send).not.toHaveBeenCalled();
  });
});

it('keeps an existing search provider, registers both skills and unloads cleanly', async () => {
  const ctx = new Context();
  await ctx.plugin(WebRuntime, {
    searchProvider: 'existing',
    fetchProvider: 'parallel',
  });
  await ctx.plugin(SkillRegistry);
  ctx.web.registerSearchProvider({
    id: 'existing',
    available: () => true,
    search: async () => ({ sources: [], truncated: false }),
  });
  const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(mcp(page));
  const fiber = await ctx.plugin(plugin, { apiKey: '' });
  await ctx.web.search({ query: 'local' });
  expect(send).not.toHaveBeenCalled();
  await ctx.web.fetch({ url });
  expect(send).toHaveBeenCalledOnce();
  const catalog = await ctx.skills.list();
  for (const name of ['parallel-check-docs', 'parallel-verify-claims']) {
    const skill = await ctx.skills.get(name);
    const entry = catalog.find((item) => item.name === name);
    expect(entry?.description).toEqual(skill?.description);
    // Harness truncates each model-facing catalog entry at 500 characters by default.
    expect(entry!.description.length).toBeLessThanOrEqual(500);
    expect(entry!.description).toMatch(/[a-z]/i);
    expect(entry!.description).toMatch(/\p{Script=Han}/u);
    expect(skill?.content).toContain('web_search');
    expect(skill?.content).toContain('web_fetch');
    expect(skill?.invocation).toEqual({
      modelInvocable: true,
      userInvocable: true,
    });
  }
  await fiber.dispose();
  expect(await ctx.skills.list()).toEqual([]);
  expect(ctx.web.listProviders()).toEqual({
    search: [{ id: 'existing' }],
    fetch: [],
  });
  await ctx.fiber.dispose();
});

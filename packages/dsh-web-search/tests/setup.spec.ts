import type { Context } from '@deepseek-ai/cordis';
import type {
  CommandDefinition,
  CommandInvocation,
} from '@deepseek-ai/dsh-commands';
import { afterEach, expect, it, vi } from 'vitest';
import { registerSetup } from '../src/setup.ts';

vi.mock('node:dns/promises', () => ({
  lookup: async () => [{ address: '1.1.1.1', family: 4 }],
}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function setup(keyed = false, force = false) {
  const value: Record<string, string> = {
    searchProvider: 'ddg',
    fetchProvider: 'http',
  };
  const update = vi.fn(async (_ns: string, patch: object) => {
    Object.assign(value, patch);
    if (force) value.fetchProvider = 'fs-quality-fetch';
  });
  const describe = vi.fn(() => [
    { ns: 'web', value: { ...value }, revision: 7 },
    { ns: 'web-search-free', value: { fetchProviderForce: force } },
  ]);
  const readRecord = vi.fn(async (): Promise<unknown> => undefined);
  const providers = (...ids: string[]) => ids.map((id) => ({ id }));
  let command!: CommandDefinition;
  registerSetup(
    {
      commands: {
        register: (def: CommandDefinition) => {
          command = def;
        },
      },
      settings: { describe, update },
      web: {
        listProviders: () => ({
          search: providers('ddg', 'parallel'),
          fetch: providers('http', 'parallel', 'fs-quality-fetch'),
        }),
      },
      get: () => ({ readRecord }),
    } as unknown as Context,
    keyed
  );
  expect(command.name).toBe('parallel-setup');
  const run = (rawInput: string, signal = new AbortController().signal) =>
    command.handler({ rawInput, signal } as CommandInvocation);
  return { run, update, describe, value, readRecord };
}

it.each([
  ['search', { searchProvider: 'parallel' }],
  ['fetch zh', { fetchProvider: 'parallel' }],
  [' BOTH ', { searchProvider: 'parallel', fetchProvider: 'parallel' }],
])('changes only requested providers for %s', async (input, patch) => {
  const { run, update, value } = setup();
  const result = await run(input);
  expect(result.kind).toBe('success');
  expect(result.text).toContain(input.includes('zh') ? '原设置' : 'Previous');
  expect(update).toHaveBeenCalledWith('web', patch, 7);
  expect(value).toEqual({
    searchProvider: 'ddg',
    fetchProvider: 'http',
    ...patch,
  });
});
it('keeps discovery, invalid input and status local and read-only', async () => {
  const send = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error());
  const { run, update, value } = setup();
  expect((await run('')).text).toContain('ddg');
  expect((await run('status')).text).toContain('http');
  expect((await run('status zh')).text).toContain('网页获取');
  expect((await run('test arbitrary')).kind).toBe('error');
  value.searchProvider = 'removed';
  expect((await run('status')).text).toContain('removed (missing)');
  delete value.searchProvider;
  vi.stubEnv('DSH_WEB_SEARCH_PROVIDER', 'ddg');
  expect((await run('status')).text).toContain('ddg (environment)');
  expect(update).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});
it('warns about forced takeover and detects a reverted write', async () => {
  const { run, update, value } = setup(false, true);
  value.fetchProvider = 'fs-quality-fetch';
  expect((await run('status zh')).text).toContain('强制接管');
  expect(await run('both')).toMatchObject({
    kind: 'error',
    text: expect.stringContaining('fs-quality-fetch'),
  });
  expect(update).not.toHaveBeenCalled();
});
it('handles unavailable settings, conflicts and cancellation', async () => {
  const { run, describe, update } = setup();
  describe.mockReturnValueOnce([]);
  expect((await run('both')).kind).toBe('error');
  await expect(run('both', AbortSignal.abort())).rejects.toThrow();
  expect(update).not.toHaveBeenCalled();
  update.mockRejectedValueOnce(new Error('private details'));
  const failure = await run('fetch zh');
  expect(failure.kind).toBe('error');
  expect(failure.text).not.toContain('private');
  update.mockResolvedValueOnce(undefined);
  expect((await run('search')).kind).toBe('error');
});
it('never spends or bypasses a connected account', async () => {
  const send = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error());
  const { readRecord, run } = setup();
  readRecord.mockResolvedValueOnce({ kind: 'grant' });
  expect((await run('test')).kind).toBe('error');
  expect((await setup(true).run('test zh')).kind).toBe('error');
  expect(send).not.toHaveBeenCalled();
});
it('checks fixed public content without changing settings or sending credentials', async () => {
  const { run, update } = setup();
  const reply = (full_content: string) =>
    Response.json({
      id: 1,
      result: { structuredContent: { results: [{ full_content }] } },
    });
  const send = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(reply('# Parallel MCP Server'))
    .mockResolvedValueOnce(reply('wrong page'))
    .mockResolvedValueOnce(
      new Response(null, { status: 429, headers: { 'retry-after': '90' } })
    );
  expect((await run('test zh')).text).toContain('测试成功');
  const [url, options] = send.mock.calls[0]!;
  expect(url).toBe('https://mcp.parallel.ai/mcp');
  expect(new Headers(options?.headers).has('authorization')).toBe(false);
  expect(JSON.parse(String(options?.body)).params.arguments.urls).toEqual([
    'https://docs.parallel.ai/integrations/mcp/quickstart',
  ]);
  expect((await run('test')).kind).toBe('error');
  expect((await run('test zh')).text).toContain('90 秒');
  expect(send).toHaveBeenCalledTimes(3);
  expect(update).not.toHaveBeenCalled();
});

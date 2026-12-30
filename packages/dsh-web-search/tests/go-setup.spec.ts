import type { Context } from '@deepseek-ai/cordis';
import { afterEach, expect, it, vi } from 'vitest';
import { registerGoSetup } from '../src/go-setup.ts';
import manifest from '../package.json' with { type: 'json' };

afterEach(() => {
  vi.restoreAllMocks();
});

type Panel = Parameters<Context['dshGo']['panel']>[1];
function setup({ keyed = false, forced = false, missing = false } = {}) {
  const user: Record<string, string> = { fetchProvider: 'http' };
  let revision = 7;
  const update = vi.fn(async (_ns: string, patch: object) => {
    Object.assign(user, patch);
    revision++;
  });
  const mutate = vi.fn(
    async (_ns: string, ops: { path: string[]; value?: string }[]) => {
      for (const { path, value } of ops) {
        if (value === undefined) delete user[path[0]!];
        else user[path[0]!] = value;
      }
      revision++;
    }
  );
  const readRecord = vi.fn(async (): Promise<unknown> => undefined);
  const storage = new Map<string, unknown>();
  let panel!: Panel;
  function open() {
    registerGoSetup(
      {
        dshGo: {
          storage,
          panel(id: string, def: Panel) {
            expect(manifest.dshGo.contributes.panels).toContainEqual(
              expect.objectContaining({ id, placement: ['plugin', 'features'] })
            );
            panel = def;
          },
        },
        web: {
          listProviders: () => ({
            search: missing ? [] : [{ id: 'parallel' }],
            fetch: [{ id: 'parallel' }],
          }),
        },
        settings: {
          update,
          mutate,
          describe: () => [
            { ns: 'web', revision, user: { ...user }, value: { ...user } },
            { ns: 'web-search-free', value: { fetchProviderForce: forced } },
          ],
        },
        get: () => ({ readRecord }),
      } as unknown as Context,
      keyed
    );
  }
  open();
  const view = async (locale = 'en') =>
    JSON.stringify(await panel.view({}, { locale }));
  const tap = (action: string, rev = revision) =>
    panel.actions[action]!({}, { locale: 'en', value: { revision: rev } });
  const probe = (signal = new AbortController().signal) =>
    (
      tap('test') as {
        result(signal: AbortSignal): Promise<{ patch: { result: string } }>;
      }
    ).result(signal);
  return { view, tap, open, probe, user, update, mutate, readRecord, storage };
}

it('opens locally in either language and leaves settings alone', async () => {
  const send = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error());
  const { view, update, tap, storage } = setup();
  expect(await view()).toContain('Use for search');
  expect(await view('zh-CN')).toContain('测试搜索');
  expect(tap('guide')).toEqual({
    link: 'https://docs.parallel.ai/integrations/mcp/quickstart',
  });
  expect(send).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
  expect(storage.size).toBe(0);
});

it.each([
  ['search', { searchProvider: 'parallel' }],
  ['fetch', { fetchProvider: 'parallel' }],
  ['both', { searchProvider: 'parallel', fetchProvider: 'parallel' }],
] as const)(
  'changes %s and restores overrides and inherited defaults after reopening',
  async (id, patch) => {
    const { tap, open, update, mutate, user, view } = setup();
    expect(await tap(id)).toMatchObject({ refresh: true, toast: 'Saved' });
    expect(update).toHaveBeenCalledWith('web', patch, 7);
    open();
    expect(await view()).toContain('Undo');
    if (id === 'search') user.fetchProvider = 'other';
    await tap('undo');
    expect(mutate).toHaveBeenCalledWith('web', expect.any(Array), 8);
    expect(user).toEqual({ fetchProvider: id === 'search' ? 'other' : 'http' });
    expect(await view()).not.toContain('Undo');
  }
);

it('rejects stale taps and does not undo a later provider selection', async () => {
  const { tap, user, update, mutate } = setup();
  await tap('both', 6);
  expect(update).not.toHaveBeenCalled();
  await tap('both');
  user.searchProvider = 'other';
  await tap('undo');
  expect(mutate).not.toHaveBeenCalled();
});
it('blocks forced fetch and absent providers even for direct invocations', async () => {
  const { tap, view, update } = setup({ forced: true, missing: true });
  expect(await view()).toContain('forced fetch');
  expect(await view()).not.toContain('Use for');
  for (const id of ['search', 'fetch', 'both']) await tap(id);
  expect(update).not.toHaveBeenCalled();
});
it('does not claim success if the settings write or undo did not stick', async () => {
  const { tap, update, mutate } = setup();
  update.mockResolvedValueOnce();
  expect(await tap('search')).toMatchObject({
    toast: expect.stringContaining('try again'),
  });
  await tap('search');
  mutate.mockResolvedValueOnce();
  expect(await tap('undo')).toMatchObject({
    toast: expect.stringContaining('try again'),
  });
});

it('avoids sending a test for connected accounts, keys or a cancelled request', async () => {
  const send = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error());
  const { probe, readRecord } = setup();
  readRecord.mockResolvedValueOnce({});
  for (const run of [probe, setup({ keyed: true }).probe])
    expect((await run()).patch.result).toContain('skipped');
  await expect(probe(AbortSignal.abort())).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(send).not.toHaveBeenCalled();
});
it('checks the fixed guide among the sources without credentials or a provider change', async () => {
  const { probe, update } = setup();
  const guide = 'https://docs.parallel.ai/integrations/mcp/quickstart';
  const response = (url: string) =>
    Response.json({
      jsonrpc: '2.0',
      id: 1,
      result: {
        structuredContent: { results: [{ url, excerpts: ['Guide'] }] },
      },
    });
  const send = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(response('https://docs.parallel.ai/other'))
    .mockResolvedValueOnce(response(guide));
  expect((await probe()).patch.result).toContain('No matching');
  expect((await probe()).patch.result).toContain(guide);
  const [url, options] = send.mock.calls[0]!;
  expect(url).toBe('https://mcp.parallel.ai/mcp');
  expect(new Headers(options?.headers).has('authorization')).toBe(false);
  expect(JSON.parse(String(options?.body)).params).toMatchObject({
    name: 'web_search',
    arguments: { objective: 'Parallel MCP quickstart site:docs.parallel.ai' },
  });
  expect(update).not.toHaveBeenCalled();
});
it('shows a retry interval and keeps transport errors private', async () => {
  const { probe } = setup();
  vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(
      new Response(null, { status: 429, headers: { 'Retry-After': '12' } })
    )
    .mockRejectedValueOnce(new Error('private'));
  expect((await probe()).patch.result).toContain('12 seconds');
  expect((await probe()).patch.result).not.toContain('private');
});

it('allows search alone during forced fetch takeover', async () => {
  const { tap, view, user } = setup({ forced: true });
  expect(await view()).toContain('Use for search');
  expect(await view()).not.toContain('Use for fetch');
  await tap('search');
  expect(user).toEqual({ searchProvider: 'parallel', fetchProvider: 'http' });
});

it('discards the old undo record if saving the next one fails', async () => {
  const { storage, tap, user, view } = setup();
  await tap('search');
  vi.spyOn(storage, 'set').mockImplementationOnce(() => {
    throw new Error('Storage full');
  });
  expect(await tap('fetch')).toMatchObject({
    toast: 'Saved, but Undo is unavailable.',
  });
  expect(await view()).not.toContain('Undo');
  expect(user).toEqual({
    searchProvider: 'parallel',
    fetchProvider: 'parallel',
  });
});

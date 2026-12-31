import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { Context } from '@deepseek-ai/cordis';
import WebRuntime from '@deepseek-ai/dsh-web';
import { afterEach, expect, it, vi } from 'vitest';
import * as plugin from '../src/index.ts';

const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
afterEach(() => vi.restoreAllMocks());

// Mount the shipped detail action with a new renderer on each visit. Only
// the host's user settings and this browser's preferences survive a restart.
function fixture(lang = 'en', searchProvider = 'ddg', prefs = new Map()) {
  const user = { fetchProvider: 'http', other: 42 };
  if (searchProvider) user.searchProvider = searchProvider;
  let revision = 0;
  const settings = {
    describe: async () => ({
      ok: true,
      value: {
        writable: true,
        namespaces: [
          {
            ns: 'web',
            revision,
            user: { ...user },
            value: { searchProvider: 'base', ...user },
          },
        ],
      },
    }),
    mutate: vi.fn(async (ns, ops, expected) => {
      if (ns !== 'web' || revision !== expected) return { ok: false };
      for (const {
        op,
        path: [key],
        value,
      } of ops) {
        if (op === 'unset') delete user[key];
        else user[key] = value;
      }
      revision++;
      return { ok: true };
    }),
  };
  const execute = vi.fn();
  const providers = {
    search: [{ id: 'ddg' }, { id: 'parallel' }],
    fetch: [{ id: 'http' }],
  };
  const visit = async () => {
    let entry, action, effect, cursor;
    const state = [];
    const buttons = new Map();
    const react = {
      useState(initial) {
        const i = cursor++;
        if (!(i in state)) state[i] = initial;
        return [state[i], (v) => (state[i] = v)];
      },
      useEffect(fn) {
        effect = fn;
      },
      useSyncExternalStore: (_, read) => read(),
      createElement(type, props, ...children) {
        if (typeof type === 'function') return type();
        if (type === 'button') buttons.set(children[0], props);
        return children.join(' ');
      },
    };
    runInNewContext(client, {
      AbortController,
      __ModuleLoader__: { load: (e) => (entry = e) },
      localStorage: {
        getItem: (k) => prefs.get(k) ?? null,
        setItem: (k, v) => prefs.set(k, v),
      },
    });
    entry
      .factory((id) =>
        id === 'react' ? react : { Button: 'button', Modal: 'dialog' }
      )
      .apply({
        slots: { inject: (_, fn) => fn(), register: (_, fn) => (action = fn) },
        locale: { getSnapshot: () => ({ active: lang }) },
        remote: {
          settings,
          web: { listProviders: async () => ({ ok: true, value: providers }) },
          commands: { execute },
        },
      });
    const render = () => {
      cursor = 0;
      buttons.clear();
      return action({
        subject: { kind: 'bundle', pkg: { name: entry.id, enabled: true } },
      });
    };
    render();
    effect?.();
    const settle = async () => {
      await new Promise(setImmediate);
      return render();
    };
    const click = async (label) => {
      const button = buttons.get(label);
      expect(button?.disabled, label).toBe(false);
      await button.onClick();
      return settle();
    };
    return { text: await settle(), click };
  };
  return { visit, user, settings, execute, providers, prefs };
}

it('offers native search once and keeps the current providers without sending anything', async () => {
  const send = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error());
  const { visit, user, settings, execute } = fixture();
  const page = await visit();
  expect(page.text).toContain('Parallel receives');
  expect(page.text).toContain('may incur charges');
  expect(page.text).toContain('Use Parallel for search');
  await page.click('Keep current');
  expect((await visit()).text).not.toContain('Use Parallel for search');
  expect(user).toEqual({
    searchProvider: 'ddg',
    fetchProvider: 'http',
    other: 42,
  });
  expect(settings.mutate).not.toHaveBeenCalled();
  expect(execute).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it.each(['ddg', ''])(
  'supports Undo for "%s" in setup and persists the next choice on restart',
  async (previous) => {
    const send = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({
        id: 1,
        result: {
          structuredContent: {
            results: [{ url: 'https://example.test', excerpts: ['source'] }],
          },
        },
      })
    );
    const { visit, user, settings, execute, prefs } = fixture('zh', previous);
    const before = { ...user };
    const page = await visit();
    expect(page.text).toContain('搜索词');
    expect(settings.mutate).not.toHaveBeenCalled();
    await page.click('使用 Parallel 搜索');
    expect(user).toEqual({ ...before, searchProvider: 'parallel' });
    expect(settings.mutate).toHaveBeenCalledWith(
      'web',
      [{ op: 'set', path: ['searchProvider'], value: 'parallel' }],
      0
    );
    await page.click('撤销');
    expect(user).toEqual(before);
    await page.click('使用 Parallel 搜索');
    const restarted = await visit();
    expect(restarted.text).not.toContain('使用 Parallel 搜索');
    expect(send).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    const ctx = new Context();
    try {
      await ctx.plugin(WebRuntime, user);
      ctx.web.registerSearchProvider({
        id: 'ddg',
        available: () => true,
        search: () => {
          throw new Error('Unexpected search route');
        },
      });
      await ctx.plugin(plugin, { apiKey: '' });
      const result = await ctx.web.search({ query: 'fixture query' });
      expect(result.sources[0].url).toBe('https://example.test');
    } finally {
      await ctx.fiber.dispose();
    }
    const reopened = await restarted.click('设置 Parallel');
    expect(reopened).toContain('搜索：parallel');
    expect(reopened).not.toContain('撤销');
    expect(user).toEqual({ ...before, searchProvider: 'parallel' });
    expect(send).toHaveBeenCalledOnce();
    expect(JSON.stringify([...prefs])).not.toContain('fixture query');
  }
);

it('does not overwrite a competing edit or offer an unavailable provider', async () => {
  const { visit, user, settings } = fixture();
  const page = await visit();
  await settings.mutate(
    'web',
    [{ op: 'set', path: ['searchProvider'], value: 'other' }],
    0
  );
  expect(await page.click('Use Parallel for search')).toContain(
    'Cannot verify'
  );
  expect(user.searchProvider).toBe('other');
  const missing = fixture();
  missing.providers.search = [];
  expect((await missing.visit()).text).not.toContain('Use Parallel for search');
});

it('never offers one profile’s Undo to another on the same origin', async () => {
  const a = fixture();
  const b = fixture('en', 'parallel', a.prefs);
  const first = await a.visit();
  await first.click('Use Parallel for search');
  const second = await b.visit();
  const dialog = await second.click('Set up Parallel');
  if (dialog.includes('Undo')) await second.click('Undo');
  expect(b.user.searchProvider).toBe('parallel');
  expect(b.settings.mutate).not.toHaveBeenCalled();
  expect(dialog).not.toContain('Undo');
  expect(JSON.stringify([...a.prefs])).not.toContain('ddg');
});

it('refuses stale Undo after an external edit', async () => {
  const { visit, user, settings } = fixture();
  const page = await visit();
  await page.click('Use Parallel for search');
  await settings.mutate(
    'web',
    [{ op: 'set', path: ['searchProvider'], value: 'other' }],
    1
  );
  expect(await page.click('Undo')).toContain('Cannot verify');
  expect(user.searchProvider).toBe('other');
});

import type { Context } from '@deepseek-ai/cordis';
import { CREDENTIAL_KEY, isRecord } from './access.ts';
import { ParallelSearchProvider } from './provider.ts';

// DSH Go provides this optional service on the phone. Its plugin kit is not
// distributed through npm. Keep the native interface out of the web client.
type Locale = { locale: string };
type Tap = Locale & { value?: unknown };
type Action = (scope: unknown, event: Tap) => unknown;
interface Panel {
  view(scope: unknown, caps: Locale): Promise<unknown>;
  data(
    scope: unknown,
    emit: (data: { result: string }) => void,
    caps: Locale
  ): void;
  actions: Record<string, Action>;
}
declare module '@deepseek-ai/cordis' {
  interface Context {
    dshGo: {
      panel(id: string, panel: Panel): () => void;
      storage: {
        get(key: string): Promise<unknown>;
        set(key: string, value: unknown): Promise<void>;
        delete(key: string): Promise<boolean>;
      };
    };
  }
}

const fields = ['searchProvider', 'fetchProvider'] as const;
type Field = (typeof fields)[number];
const guide = 'https://docs.parallel.ai/integrations/mcp/quickstart';
const undoKey = 'setup.previous';
const translate =
  ({ locale }: Locale) =>
  (en: string, zh: string) =>
    locale.startsWith('zh') ? zh : en;

function read(ctx: Context) {
  const rows = ctx.settings.describe({ redactSecrets: true });
  const web = rows.find((r) => r.ns === 'web');
  if (!web || !isRecord(web.value)) throw new Error('Web settings unavailable');
  const free = rows.find((r) => r.ns === 'web-search-free')?.value;
  const providers = ctx.web.listProviders();
  return {
    revision: web.revision,
    value: web.value,
    user: isRecord(web.user) ? web.user : {},
    forced: isRecord(free) && free.fetchProviderForce === true,
    available: (field: Field) =>
      providers[field === 'searchProvider' ? 'search' : 'fetch'].some(
        (p) => p.id === 'parallel'
      ),
  };
}

type State = ReturnType<typeof read>;

// Only restore fields we changed and only while they still point at us.
// null means the choice was inherited, not an explicit user override.
function restoreOps(state: State, previous: unknown) {
  if (!isRecord(previous)) return [];
  const keys = fields.filter((key) => Object.hasOwn(previous, key));
  if (
    keys.some(
      (key) =>
        state.value[key] !== 'parallel' ||
        state.user[key] !== 'parallel' ||
        (previous[key] !== null && typeof previous[key] !== 'string') ||
        (key === 'fetchProvider' && state.forced)
    )
  )
    return [];
  return keys.map((key) =>
    previous[key] === null
      ? { op: 'unset' as const, path: [key] as const }
      : {
          op: 'set' as const,
          path: [key] as const,
          value: previous[key] as string,
        }
  );
}

async function sampleSearch(
  ctx: Context,
  keyed: boolean,
  event: Tap,
  signal: AbortSignal
) {
  const t = translate(event);
  const show = (text: string) => ({ patch: { result: text } });
  try {
    signal.throwIfAborted();
    if (keyed || (await ctx.get('credentials')?.readRecord(CREDENTIAL_KEY)))
      return show(
        t(
          'Free test skipped. A key or account is connected.',
          '已连接账号或密钥，已跳过免费测试。'
        )
      );
    const provider = new ParallelSearchProvider({
      apiKey: '',
      maxCharsTotal: 2000,
    });
    const { sources } = await provider.search(
      { query: 'Parallel MCP quickstart site:docs.parallel.ai' },
      AbortSignal.any([signal, AbortSignal.timeout(20000)])
    );
    signal.throwIfAborted();
    if (sources.some((s) => s.url.split(/[?#]/)[0] === guide))
      return show(
        t('Search found the MCP quickstart', '已找到 MCP 快速入门指南') +
          '\n' +
          guide
      );
    return show(
      t(
        'No matching source found. Try again later.',
        '未找到相关来源，请稍后重试。'
      )
    );
  } catch (error) {
    signal.throwIfAborted();
    const retry =
      error instanceof Error &&
      /\(429\)\. Retry after (\d+) seconds/.exec(error.message);
    if (retry)
      return show(
        t(
          'Rate limited. Try again in ' + retry[1] + ' seconds.',
          '已达上限，请在 ' + retry[1] + ' 秒后重试。'
        )
      );
    if (error instanceof Error && error.message.includes('(429)'))
      return show(
        t('Rate limited. Try again later.', '已达上限，请稍后重试。')
      );
    return show(
      t(
        'Search failed. Check your connection or try again later.',
        '搜索失败，请检查网络或稍后重试。'
      )
    );
  }
}

export function registerGoSetup(ctx: Context, keyed: boolean) {
  const go = ctx.dshGo;
  const store = go.storage;
  const change =
    (targets: readonly Field[] | 'undo'): Action =>
    async (_, event) => {
      const t = translate(event);
      const retry = {
        refresh: true,
        toast: t('Check your settings and try again.', '请检查设置后重试。'),
      };
      try {
        const before = read(ctx);
        if (!isRecord(event.value) || event.value.revision !== before.revision)
          return retry;
        if (targets === 'undo') {
          const ops = restoreOps(before, await store.get(undoKey));
          if (!ops.length) return retry;
          await ctx.settings.mutate('web', ops, before.revision);
          const restored = read(ctx);
          if (
            ops.some(
              (op) =>
                restored.user[op.path[0]] !==
                (op.op === 'set' ? op.value : undefined)
            )
          )
            return retry;
          await store.delete(undoKey);
          return {
            refresh: true,
            toast: t('Previous settings restored', '已恢复原设置'),
          };
        }
        const keys = targets.filter((k) => before.value[k] !== 'parallel');
        if (
          !keys.length ||
          keys.some(
            (k) =>
              !before.available(k) || (before.forced && k === 'fetchProvider')
          )
        )
          return retry;
        const previous = Object.fromEntries(
          keys.map((k) => [k, before.user[k] ?? null])
        );
        await ctx.settings.update(
          'web',
          Object.fromEntries(keys.map((k) => [k, 'parallel'])),
          before.revision
        );
        const saved = read(ctx);
        if (keys.some((k) => saved.value[k] !== 'parallel')) return retry;
        try {
          await store.set(undoKey, previous);
        } catch {
          await store.delete(undoKey);
          return {
            refresh: true,
            toast: t(
              'Saved, but Undo is unavailable.',
              '设置已保存，无法撤销。'
            ),
          };
        }
        return { refresh: true, toast: t('Saved', '已保存') };
      } catch {
        return retry;
      }
    };
  go.panel('setup', {
    data(_, emit, caps) {
      emit({
        result: translate(caps)(
          'Try a free search for the MCP quickstart without changing your settings.',
          '免费试搜 MCP 快速入门指南，不更改设置。'
        ),
      });
    },
    async view(_, caps) {
      const t = translate(caps);
      try {
        const state = read(ctx);
        const button = (label: string, id: string) => ({
          label,
          action: { id, args: { revision: state.revision } },
        });
        const items = [];
        const [search, fetch] = fields.map(
          (k) => state.available(k) && state.value[k] !== 'parallel'
        );
        if (search)
          items.push(button(t('Use for search', '用于搜索'), 'search'));
        if (fetch && !state.forced)
          items.push(button(t('Use for fetch', '用于网页获取'), 'fetch'));
        if (search && fetch && !state.forced)
          items.push(button(t('Use for both', '两者都用'), 'both'));
        if (restoreOps(state, await store.get(undoKey)).length)
          items.push(button(t('Undo', '撤销'), 'undo'));
        const label = (key: Field) => {
          const id =
            state.value[key] ??
            (key === 'searchProvider'
              ? process.env.DSH_WEB_SEARCH_PROVIDER
              : process.env.DSH_WEB_FETCH_PROVIDER);
          if (id === 'http') return 'HTTP';
          return typeof id === 'string'
            ? id === 'parallel'
              ? 'Parallel'
              : id
            : t('Automatic', '自动');
        };
        const children: object[] = [
          {
            type: 'keyValue',
            items: [
              [t('Search', '搜索'), label('searchProvider')],
              [t('Fetch', '网页获取'), label('fetchProvider')],
            ],
          },
          {
            type: 'text',
            tone: 'muted',
            text: t(
              'Free with limits when signed out. Keys and connected accounts may incur charges.',
              '未登录时可免费使用，额度有限。使用密钥或已连接的账号可能产生费用。'
            ),
          },
        ];
        if (!fields.every(state.available))
          children.push({
            type: 'callout',
            tone: 'warn',
            text: t(
              'A Parallel provider is unavailable. Check the plugin and restart the engine.',
              'Parallel 服务不可用。请检查插件并重启引擎。'
            ),
          });
        if (state.forced)
          children.push({
            type: 'callout',
            tone: 'warn',
            text: t(
              'Turn off forced fetch in Free Search to change fetch.',
              '请先关闭 Free Search 的强制接管网页获取功能。'
            ),
          });
        if (items.length) children.push({ type: 'actions', items });
        children.push(
          { type: 'text', text: { $: 'data.result' } },
          {
            type: 'actions',
            items: [
              {
                label: t('Test search', '测试搜索'),
                action: 'test',
                icon: 'search',
                style: 'primary',
              },
              {
                label: t('Open guide', '打开指南'),
                action: 'guide',
                icon: 'external',
              },
            ],
          }
        );
        return { type: 'stack', children };
      } catch {
        return {
          type: 'callout',
          tone: 'warn',
          text: t(
            'Web settings unavailable. Reopen this panel.',
            '无法读取网页设置，请重新打开面板。'
          ),
        };
      }
    },
    actions: {
      search: change(['searchProvider']),
      fetch: change(['fetchProvider']),
      both: change(fields),
      undo: change('undo'),
      guide: () => ({ link: guide }),
      test: (_, event) => ({
        pending: {
          label: translate(event)('Searching…', '搜索中…'),
          timeoutMs: 25000,
        },
        result: (signal: AbortSignal) =>
          sampleSearch(ctx, keyed, event, signal),
      }),
    },
  });
}

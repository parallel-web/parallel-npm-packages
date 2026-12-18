import { randomUUID } from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-commands';
import type {} from '@deepseek-ai/dsh-settings';
import { CREDENTIAL_KEY, isRecord } from './access.ts';
import { ParallelFetchProvider } from './fetch.ts';

type Translate = (en: string, zh: string) => string;

async function testParallel(
  ctx: Context,
  keyed: boolean,
  signal: AbortSignal,
  t: Translate
) {
  try {
    if (keyed || (await ctx.get('credentials')?.readRecord(CREDENTIAL_KEY))) {
      return {
        kind: 'error' as const,
        text: t(
          'Free test skipped. Sign out and remove any configured key first.',
          '已跳过免费测试。请先退出 Parallel 账号并移除已配置的密钥。'
        ),
      };
    }
    // Never route the probe through another provider or attach a credential.
    const provider = new ParallelFetchProvider('', randomUUID());
    const result = await provider.fetch(
      { url: 'https://docs.parallel.ai/integrations/mcp/quickstart' },
      AbortSignal.any([signal, AbortSignal.timeout(20000)])
    );
    signal.throwIfAborted();
    if (
      result.body?.kind !== 'text' ||
      !/Parallel MCP Server/i.test(result.body.content)
    )
      throw new Error();
    return {
      kind: 'success' as const,
      text: t(
        'Success. Parallel read “Parallel MCP Server” from docs.parallel.ai without a key. Try asking which tools work without signing in.',
        '测试成功。Parallel 无需密钥即可从 docs.parallel.ai 读取“Parallel MCP Server”。试着问：哪些工具无需登录即可使用？'
      ),
    };
  } catch (error) {
    signal.throwIfAborted();
    const delay =
      error instanceof Error &&
      /\(429\)\. Retry after (\d+) seconds\./.exec(error.message);
    return {
      kind: 'error' as const,
      text: delay
        ? t(
            'Rate limited. Retry in ' + delay[1] + ' seconds.',
            '已达上限，请在 ' + delay[1] + ' 秒后重试。'
          )
        : t(
            'Could not read the Parallel MCP guide. Check access to mcp.parallel.ai and retry later. Free limits may apply.',
            '未能验证 Parallel MCP Server。请检查能否访问 mcp.parallel.ai，稍后重试。免费额度可能已用完。'
          ),
    };
  }
}

export function registerSetup(ctx: Context, keyed: boolean): void {
  ctx.commands.register({
    name: 'parallel-setup',
    description: 'Choose providers or test Parallel · 选择服务或测试 Parallel',
    input: { hint: 'both | search | fetch | status | test [zh]' },
    handler: async ({ rawInput, signal }) => {
      signal.throwIfAborted();
      const args = rawInput.trim().toLowerCase().split(/\s+/);
      const zh = args.at(-1) === 'zh';
      if (zh) args.pop();
      const choice = args.join(' ') || 'status';
      const t: Translate = (en, cn) => (zh ? cn : en);
      const access = keyed
        ? t('API key in use. Charges apply.', '正在使用密钥，按量计费。')
        : t(
            'Free when signed out. Connected accounts may be billed.',
            '未登录可免费使用，已连接账号可能产生费用。'
          );
      const help = t(
        'Use /parallel-setup both, search or fetch. For a free docs.parallel.ai check, run /parallel-setup test.',
        '输入 /parallel-setup both zh、search zh 或 fetch zh。输入 /parallel-setup test zh 免费测试 docs.parallel.ai。'
      );
      if (choice === 'test') return testParallel(ctx, keyed, signal, t);
      if (!['both', 'search', 'fetch', 'status'].includes(choice))
        return { kind: 'error', text: help };
      const settings = t(
        'Plugins → Web search and fetch',
        '插件 → 网页搜索与获取'
      );
      function read() {
        const rows = ctx.settings.describe({ redactSecrets: true });
        const web = rows.find((row) => row.ns === 'web');
        if (!web || !isRecord(web.value)) throw new Error();
        const free = rows.find((row) => row.ns === 'web-search-free')?.value;
        const providers = ctx.web.listProviders();
        function label(
          id: unknown,
          env: string | undefined,
          list: readonly { readonly id: string }[]
        ) {
          const selected = typeof id === 'string' ? id : env;
          if (selected === undefined)
            return t('automatic (route dependent)', '自动（取决于路由）');
          return (
            selected +
            (typeof id === 'string'
              ? ''
              : t(' (environment)', '（环境变量）')) +
            (list.some((p) => p.id === selected)
              ? ''
              : t(' (missing)', '（未注册）'))
          );
        }
        const summary =
          t('Search: ', '搜索：') +
          label(
            web.value.searchProvider,
            process.env.DSH_WEB_SEARCH_PROVIDER,
            providers.search
          ) +
          t('. Fetch: ', '。网页获取：') +
          label(
            web.value.fetchProvider,
            process.env.DSH_WEB_FETCH_PROVIDER,
            providers.fetch
          );
        const warning =
          isRecord(free) && free.fetchProviderForce === true
            ? t(
                ' Disable forced fetch takeover in Free Search.',
                ' 请关闭 Free Search 的强制接管网页获取功能。'
              )
            : '';
        return { value: web.value, revision: web.revision, summary, warning };
      }
      try {
        const before = read();
        if (choice === 'status')
          return {
            kind: 'success',
            text:
              before.summary +
              '. ' +
              before.warning +
              ' ' +
              access +
              ' ' +
              help,
          };
        if (
          before.warning &&
          choice !== 'search' &&
          before.value.fetchProvider !== 'parallel'
        ) {
          return { kind: 'error', text: before.summary + '.' + before.warning };
        }
        const patch = {
          ...(choice !== 'fetch' ? { searchProvider: 'parallel' } : {}),
          ...(choice !== 'search' ? { fetchProvider: 'parallel' } : {}),
        };
        await ctx.settings.update('web', patch, before.revision);
        const saved = read();
        if (!Object.keys(patch).every((k) => saved.value[k] === 'parallel'))
          return {
            kind: 'error',
            text:
              saved.summary +
              t(
                '. Choice did not stick. Disable forced overrides in competing plugins.',
                '。设置未生效，请关闭其他插件的强制接管。'
              ) +
              saved.warning,
          };
        return {
          kind: 'success',
          text:
            saved.summary +
            '. ' +
            saved.warning +
            ' ' +
            access +
            t(' Restore in ', ' 在此恢复原设置：') +
            settings +
            t('. Previous: ', '。原设置：') +
            before.summary,
        };
      } catch {
        signal.throwIfAborted();
        return {
          kind: 'error',
          text:
            t('Could not verify providers. Recheck ', '无法确认服务，请检查') +
            settings,
        };
      }
    },
  });
}

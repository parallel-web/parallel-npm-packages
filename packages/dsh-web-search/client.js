// DSH loads this entry in the Web and Desktop renderer. The connector
// already owns the keyed bundle slots, so contribute a detail action.
globalThis.__ModuleLoader__.load({
  id: '@parallel-web/dsh-web-search',
  factory(require) {
    const {
      createElement: h,
      useState,
      useSyncExternalStore,
    } = require('react');
    const {
      Button,
      Modal,
    } = require('@deepseek-ai/dsh-client-ui-primitives/client');

    function apply(ctx) {
      const { settings, web } = ctx.remote;
      const locale = ctx.locale;
      function Setup() {
        const zh =
          useSyncExternalStore(
            (notify) => locale.subscribe(notify),
            () => locale.getSnapshot().active
          ) === 'zh';
        const t = (en, cn) => (zh ? cn : en);
        const [open, show] = useState(false);
        const [data, setData] = useState();
        const [busy, setBusy] = useState(false);
        const [message, report] = useState('');
        const [undo, remember] = useState();
        const title = t('Set up Parallel', '设置 Parallel');
        const fields = ['searchProvider', 'fetchProvider'];
        const close = () => {
          if (!busy) show(false);
        };

        async function refresh(ops) {
          setBusy(true);
          report('');
          try {
            if (ops) {
              const result = await settings.mutate('web', ops, data.revision);
              if (!result.ok) throw new Error();
            }
            const [read, list] = await Promise.all([
              settings.describe(),
              web.listProviders(),
            ]);
            if (!read.ok || !list.ok) throw new Error();
            const find = (ns) =>
              read.value.namespaces.find((row) => row.ns === ns);
            const current = find('web');
            if (!current) throw new Error();
            const value = current.value;
            setData({
              value,
              revision: current.revision,
              providers: list.value,
              force:
                find('web-search-free')?.value?.fetchProviderForce === true,
            });
            if (ops) {
              if (
                !ops.every(
                  ({ path: [key], value: expected }) => value[key] === expected
                )
              ) {
                remember();
                report(
                  t(
                    'Selection changed. Check other plugins for forced overrides.',
                    '设置已变更，请检查其他插件是否强制接管。'
                  )
                );
              } else {
                remember(
                  ops === undo
                    ? undefined
                    : ops.map(({ path }) => {
                        const previous = data.value[path[0]];
                        return previous === undefined
                          ? { op: 'unset', path }
                          : { op: 'set', path, value: previous };
                      })
                );
                report(
                  t(
                    'Saved. You can change providers under Web search and fetch.',
                    '已保存。可在“网页搜索与获取”中更改服务。'
                  )
                );
              }
            }
          } catch {
            setData();
            remember();
            report(
              t(
                'Cannot verify settings. Reopen setup or check Web search and fetch.',
                '无法确认设置。请重新打开设置或检查网页搜索与获取。'
              )
            );
          } finally {
            setBusy(false);
          }
        }

        async function test() {
          setBusy(true);
          report(t('Reading docs.parallel.ai…', '正在读取 docs.parallel.ai…'));
          try {
            const active = Object.values(
              ctx.sessions.list.getSnapshot().byId
            ).find((row) => row.retainedBy.mainView > 0);
            if (!active) throw new Error();
            const result = await ctx.remote.commands.execute(
              active.id,
              zh ? '/parallel-setup test zh' : '/parallel-setup test',
              []
            );
            if (!result.ok || !result.value?.result.text) throw new Error();
            report(result.value.result.text);
          } catch {
            report(
              t(
                'Open a chat and run /parallel-setup test.',
                '请在聊天中输入 /parallel-setup test zh。'
              )
            );
          } finally {
            setBusy(false);
          }
        }

        const button = (text, action, disabled = false) =>
          h(
            Button,
            {
              variant: 'outline',
              size: 'sm',
              disabled: busy || disabled,
              onClick: action,
            },
            text
          );
        const has = (i, id) =>
          data.providers[i ? 'fetch' : 'search'].some((p) => p.id === id);
        function choose(text, ...indices) {
          const changes = indices.filter(
            (i) => data.value[fields[i]] !== 'parallel'
          );
          return button(
            text,
            () =>
              refresh(
                changes.map((i) => ({
                  op: 'set',
                  path: [fields[i]],
                  value: 'parallel',
                }))
              ),
            !changes.length ||
              indices.some((i) => !has(i, 'parallel')) ||
              (data.force && changes.includes(1))
          );
        }
        return h(
          'div',
          null,
          button(title, () => {
            show(true);
            remember();
            setData();
            void refresh();
          }),
          open &&
            h(
              Modal,
              { open, title, onClose: close, closeLabel: t('Close', '关闭') },
              data &&
                h(
                  'div',
                  { style: { display: 'grid', gap: 14, lineHeight: 1.45 } },
                  h(
                    'div',
                    null,
                    fields
                      .map((key, i) => {
                        const id = data.value[key];
                        return (
                          (i
                            ? t('Fetch: ', '网页获取：')
                            : t('Search: ', '搜索：')) +
                          (id
                            ? id +
                              (has(i, id) ? '' : t(' (missing)', '（未注册）'))
                            : t('automatic / environment', '自动或环境变量'))
                        );
                      })
                      .join(' · ')
                  ),
                  h(
                    'div',
                    null,
                    t(
                      'Choose which tools use Parallel. Keys and connected accounts may incur charges.',
                      '选择此配置中要更改的工具。使用密钥或已连接的账号可能产生费用。'
                    )
                  ),
                  data.force &&
                    h(
                      'strong',
                      null,
                      t(
                        'Disable forced fetch takeover in Free Search first.',
                        '请先关闭 Free Search 的强制接管网页获取功能。'
                      )
                    ),
                  h(
                    'div',
                    { style: { display: 'flex', flexWrap: 'wrap', gap: 8 } },
                    choose(t('Both', '两者都用'), 0, 1),
                    choose(t('Search only', '仅更改搜索'), 0),
                    choose(t('Fetch only', '仅更改网页获取'), 1),
                    undo
                      ? button(t('Undo', '撤销'), () => refresh(undo))
                      : button(t('Keep current', '保持不变'), close)
                  ),
                  h(
                    'div',
                    null,
                    t(
                      'Test a public guide URL directly with Parallel in this chat. No key or settings change needed.',
                      '在当前会话中直连测试。无需密钥，将公开指南网址发送至 Parallel，不更改服务设置。'
                    )
                  ),
                  button(
                    t(
                      'Test with docs.parallel.ai',
                      '测试读取 docs.parallel.ai'
                    ),
                    test
                  )
                ),
              h(
                'p',
                {
                  role: 'status',
                  style: { margin: message ? '14px 0 0' : 0, lineHeight: 1.45 },
                },
                message
              )
            )
        );
      }
      ctx.slots.inject('plugins.detail.actions', () =>
        ctx.slots.register(
          { name: 'plugins.detail.actions', id: 'parallel.setup' },
          ({ subject }) =>
            subject.kind === 'bundle' &&
            subject.pkg.name === '@parallel-web/dsh-web-search' &&
            subject.pkg.enabled
              ? h(Setup)
              : null
        )
      );
    }
    return {
      inject: [
        'slots',
        'locale',
        'remote',
        'remote.settings',
        'remote.web',
        'sessions',
        'remote.commands',
      ],
      apply,
    };
  },
});

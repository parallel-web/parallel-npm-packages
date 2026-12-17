import {
  ACCOUNT,
  ACCOUNT_URL,
  isRecord,
  CREDENTIAL_KEY,
  MCP_ENDPOINT,
  accountTools,
  freeTools,
} from './access.ts';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-mcp-account';
import type { McpServerRegistration } from '@deepseek-ai/dsh-mcp-manager';
import type {} from '@deepseek-ai/dsh-tools';
import { accountCopy } from './account.ts';
import { publicUrl } from './fetch.ts';
import { registerAccountSkills } from './skills.ts';
import { USER_AGENT } from './transport.ts';

const FREE = 'parallel_free';
const confirmation = new Map([
  [
    'web_monitor_create',
    'Create a recurring Parallel monitor? Future runs can incur charges.',
  ],
  [
    'web_monitor_cancel',
    'Permanently cancel this Parallel monitor? This cannot be undone.',
  ],
  ['send_feedback', 'Send this report and its contents to the Parallel team?'],
]);

function parallelTool(name: string) {
  return /^mcp__parallel_(?:free|account)__(.+)$/.exec(name)?.[1];
}

async function checkAction(tool: string, args: unknown) {
  const reason = confirmation.get(tool);
  if (reason) return { kind: 'ask' as const, reason };
  if (tool === 'web_fetch') {
    try {
      if (
        !isRecord(args) ||
        !Array.isArray(args.urls) ||
        !args.urls.length ||
        args.urls.length > 20
      )
        throw Error();
      for (const url of args.urls) {
        if (typeof url !== 'string' || url.includes('#')) throw Error();
        await publicUrl(url);
      }
    } catch {
      return {
        kind: 'deny' as const,
        reason:
          'Only public URLs without credentials or fragments may be sent to Parallel.',
      };
    }
  }
  return { kind: 'allow' as const };
}

export function registerMcp(
  ctx: Context,
  apiKey: string,
  sessionId: string
): void {
  const manager = ctx.mcpManager;
  const headers = {
    'User-Agent': USER_AGENT,
    'x-parallel-session-id': sessionId,
  };
  const shared = {
    transport: 'streamable-http',
    toolLoading: 'on-demand',
    toolCallTimeoutMs: 300_000,
    headers,
  } satisfies McpServerRegistration;
  // Use the host approval path for external writes. Preserve stricter policies.
  ctx.on('tools/pre-execute', async (exec, next) => {
    const matched = parallelTool(exec.name);
    if (!matched) return next();
    const downstream = await next();
    if (downstream.kind === 'deny' || downstream.kind === 'cancel')
      return downstream;
    const decision = await checkAction(matched, exec.arguments);
    return decision.kind === 'allow' ? downstream : decision;
  });
  // Harness rejects these calls before dispatch. Make that explicit to the
  // model, retaining the original failure and any stricter host policy.
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next();
    if (
      !result.isError ||
      result.error.info?.code !== 'APPROVAL_REJECTED' ||
      decision.kind !== 'accept' ||
      'value' in decision ||
      decision.content
    )
      return decision;
    const tool = parallelTool(exec.name);
    if (!tool || !confirmation.has(tool)) return decision;
    const outcome =
      tool === 'send_feedback'
        ? 'No feedback was sent.'
        : tool === 'web_monitor_create'
          ? 'No monitor was created.'
          : 'No monitor was cancelled.';
    return {
      ...decision,
      content: [
        ...result.content,
        {
          type: 'text',
          text: outcome + ' The user declined this action. Do not retry.',
        },
      ],
    };
  });
  if (apiKey) {
    if (apiKey.includes('${') || /[\r\n]/.test(apiKey))
      throw new Error('Invalid Parallel API key format.');
    manager.register(ACCOUNT, {
      ...shared,
      url: MCP_ENDPOINT + '?tools=' + accountTools.join(','),
      headers: { ...headers, Authorization: 'Bearer ' + apiKey },
    });
  } else {
    // The host owns OAuth, including browser callbacks, refresh and sign-out.
    manager.register(ACCOUNT, {
      ...shared,
      url: ACCOUNT_URL,
      oauth: { credentialKey: CREDENTIAL_KEY },
    });
    ctx.inject(['mcpAccounts'], (scope) => {
      scope.effect(
        () =>
          scope.mcpAccounts.register({
            server: ACCOUNT,
            packageName: '@parallel-web/dsh-web-search',
            copy: accountCopy,
          }),
        'Parallel account'
      );
    });
    let unregisterFree: (() => void) | undefined;
    const sync = () => {
      const account = manager.list().find((s) => s.name === ACCOUNT);
      const anonymous =
        account?.status.state === 'waiting-authorization' &&
        account.status.reason === 'missing';
      if (!anonymous) {
        const dispose = unregisterFree;
        unregisterFree = undefined;
        dispose?.();
      } else if (!unregisterFree) {
        unregisterFree = manager.register(FREE, {
          ...shared,
          url: MCP_ENDPOINT + '?tools=' + freeTools.join(','),
        });
      }
    };
    ctx.on('mcp-manager/status', (name) => {
      if (name === ACCOUNT) sync();
    });
    sync();
  }
  ctx.inject(['skills'], registerAccountSkills);
}

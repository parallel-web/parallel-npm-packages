import type { Context } from '@deepseek-ai/cordis';
import type { CredentialKey } from '@deepseek-ai/dsh-credentials';
import type {} from '@deepseek-ai/dsh-mcp-manager';

export const ACCOUNT = 'parallel_account';
export const CREDENTIAL_KEY = 'mcp-client/parallel-dsh' as CredentialKey;
export const MCP_ENDPOINT = 'https://mcp.parallel.ai/mcp';
const commonTools = [
  'web_decisions',
  'find_verticals',
  'search_vertical',
  'image_search',
  'send_feedback',
];
export const freeTools = [...commonTools, 'web_search', 'web_fetch'];
export const accountTools = [
  ...commonTools,
  'web_research',
  'web_monitor_create',
  'web_monitor_list',
  'web_monitor_events',
  'web_monitor_cancel',
  'web_search',
  'web_fetch',
];
// This URL is part of Harness's grant binding. Changing it requires reauthorization.
export const ACCOUNT_URL =
  MCP_ENDPOINT + '?login&tools=' + accountTools.join(',');
export type TokenSource = (signal?: AbortSignal) => Promise<string | undefined>;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalidGrant(): never {
  throw new Error('Reconnect Parallel in Plugins before using your account.');
}

// Harness 0.3 owns refresh and sign-out. A native web provider runs outside
// the MCP tool dispatcher. Read only this connector's versioned grant, never
// cache it, and bind requests to the same resource as the managed server.
export function accountToken(ctx: Context): TokenSource {
  return async (signal) => {
    signal?.throwIfAborted();
    const manager = ctx.get('mcpManager');
    const store = ctx.get('credentials');
    if (!manager || !store) return;
    const read = async () => {
      const record = await store.readRecord(CREDENTIAL_KEY);
      if (!record) return;
      const g = record.kind === 'grant' ? record.payload : undefined;
      if (
        !isRecord(g) ||
        g.type !== 'mcp-oauth-grant' ||
        g.version !== 1 ||
        typeof g.id !== 'string' ||
        !g.id ||
        g.configuredClientId !== undefined ||
        g.configuredScope !== undefined ||
        g.serverUrl !== ACCOUNT_URL ||
        g.issuer !== 'https://platform.parallel.ai/getServiceKeys' ||
        (g.resource !== undefined && g.resource !== ACCOUNT_URL) ||
        !isRecord(g.tokens) ||
        typeof g.tokens.access_token !== 'string' ||
        !g.tokens.access_token ||
        /[^\x21-\x7e]/.test(g.tokens.access_token) ||
        (g.expiresAt !== undefined &&
          (typeof g.expiresAt !== 'number' || !Number.isFinite(g.expiresAt)))
      )
        return invalidGrant();
      return { id: g.id, access: g.tokens.access_token, expires: g.expiresAt };
    };
    let grant = await read();
    if (!grant) return;
    if (grant.expires !== undefined && grant.expires <= Date.now()) {
      // Probe uses the host's serialized token refresh. No billable call is replayed.
      const result = await manager.probe(ACCOUNT, signal ? { signal } : {});
      if (!result.ok) return invalidGrant();
      // A concurrent sign-out or account switch must not move this request
      // onto another account's credits.
      const refreshed = await read();
      if (
        refreshed?.id !== grant.id ||
        (refreshed.expires !== undefined && refreshed.expires <= Date.now())
      )
        return invalidGrant();
      grant = refreshed;
    }
    signal?.throwIfAborted();
    return grant.access;
  };
}

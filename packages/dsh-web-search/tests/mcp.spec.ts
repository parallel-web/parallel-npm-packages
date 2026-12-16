import type { Context } from '@deepseek-ai/cordis';
import type { McpServerRegistration } from '@deepseek-ai/dsh-mcp-manager';
import { describe, expect, it, vi } from 'vitest';
import { ACCOUNT, CREDENTIAL_KEY, MCP_ENDPOINT } from '../src/access.ts';
import { registerMcp } from '../src/mcp.ts';
import { registerSetup } from '../src/setup.ts';

const free = [
  'web_search',
  'web_fetch',
  'web_decisions',
  'image_search',
  'find_verticals',
  'search_vertical',
  'send_feedback',
];
const full = [
  ...free,
  'web_research',
  'web_monitor_create',
  'web_monitor_list',
  'web_monitor_events',
  'web_monitor_cancel',
];

type Decision = { kind: string; reason?: string };
type Hook = (
  input: { name: string; arguments: unknown },
  next: () => Promise<Decision>
) => Promise<Decision>;

type PostHook = (
  input: { name: string },
  result: {
    isError: boolean;
    error: { info: { code: string } };
    content: unknown[];
  },
  next: () => Promise<Decision>
) => Promise<Decision & { content?: { text: string }[] }>;

function managed(key = '') {
  const entries = new Map<string, McpServerRegistration>();
  let status = { state: 'waiting-authorization', reason: 'missing' };
  let notify: (name: string) => void;
  let hook: Hook;
  let post: PostHook;
  const skills: string[] = [];
  const manager = {
    register(name: string, entry: McpServerRegistration) {
      if (entries.has(name)) throw new Error('Duplicate ' + name);
      entries.set(name, entry);
      return () => entries.delete(name);
    },
    list: () => [{ name: ACCOUNT, status }],
  };
  const host = {
    mcpManager: manager,
    skills: { register: (skill: { name: string }) => skills.push(skill.name) },
    inject(deps: string[], cb: (scope: unknown) => void) {
      if (deps.includes('skills')) cb(host);
    },
    on(event: string, cb: Hook & PostHook & typeof notify) {
      if (event === 'tools/pre-execute') hook = cb;
      if (event === 'tools/post-execute') post = cb;
      if (event === 'mcp-manager/status') notify = cb;
    },
  };
  registerMcp(host as unknown as Context, key, 'test-session');
  return {
    entries,
    skills,
    update(state: string, reason = '') {
      status = { state, reason };
      notify(ACCOUNT);
    },
    run(
      name: string,
      args: unknown = {},
      decision: Decision = { kind: 'allow' }
    ) {
      return hook({ name, arguments: args }, async () => decision);
    },
    rejected(name: string, code = 'APPROVAL_REJECTED', kind = 'accept') {
      return post(
        { name },
        {
          isError: true,
          error: { info: { code } },
          content: [{ type: 'text', text: 'Rejected' }],
        },
        async () => ({ kind })
      );
    },
    catalog(name: string) {
      const server = entries.get(name);
      expect(server?.toolLoading).toBe('on-demand');
      const url = new URL(server!.url!);
      expect(url.origin + url.pathname).toBe(MCP_ENDPOINT);
      return url.searchParams.get('tools')?.split(',').sort();
    },
  };
}

describe('Managed Parallel tools', () => {
  it('offers one free loader while signed out and withdraws it on authorization or failure', () => {
    const h = managed();
    expect(h.catalog('parallel_free')).toEqual([...free].sort());
    expect(h.entries.get('parallel_free')?.headers).not.toHaveProperty(
      'Authorization'
    );
    expect(h.catalog(ACCOUNT)).toEqual([...full].sort());
    expect(h.entries.get(ACCOUNT)?.oauth).toMatchObject({
      credentialKey: CREDENTIAL_KEY,
    });
    expect(h.skills).toEqual(['parallel-research', 'parallel-monitor']);
    h.update('connected');
    h.update('waiting-authorization', 'rejected');
    expect([...h.entries.keys()]).toEqual([ACCOUNT]);
    h.update('waiting-authorization', 'missing');
    h.update('waiting-authorization', 'missing');
    expect(h.catalog('parallel_free')).toEqual([...free].sort());
  });

  it('registers only the authenticated server with an API key', () => {
    const h = managed('test-key');
    expect([...h.entries.keys()]).toEqual([ACCOUNT]);
    expect(h.catalog(ACCOUNT)).toEqual([...full].sort());
    expect(h.entries.get(ACCOUNT)?.oauth).toBeUndefined();
    expect(h.entries.get(ACCOUNT)?.headers).toMatchObject({
      Authorization: 'Bearer test-key',
      'x-parallel-session-id': 'test-session',
    });
  });

  it.each(['bad\r\nheader', '${credential:ANOTHER}'])(
    'rejects unsafe keys',
    (key) => {
      expect(() => managed(key)).toThrow(/Invalid/);
    }
  );

  it.each([
    'account__web_monitor_create',
    'account__web_monitor_cancel',
    'account__send_feedback',
    'free__send_feedback',
  ])('asks before %s, preserving a denial or cancellation', async (tool) => {
    const { run } = managed();
    const name = 'mcp__parallel_' + tool;
    expect(await run(name)).toMatchObject({
      kind: 'ask',
      reason: expect.any(String),
    });
    for (const kind of ['deny', 'cancel'])
      expect(await run(name, {}, { kind })).toEqual({ kind });
  });

  it.each([
    ['free__send_feedback', 'No feedback was sent.'],
    ['account__web_monitor_create', 'No monitor was created.'],
    ['account__web_monitor_cancel', 'No monitor was cancelled.'],
  ])('reports a rejected %s as unexecuted', async (tool, outcome) => {
    const { rejected } = managed();
    const name = 'mcp__parallel_' + tool;
    const decision = await rejected(name);
    expect(decision.content?.[0]?.text).toBe('Rejected');
    expect(decision.content?.[1]?.text).toContain(outcome);
    expect(await rejected(name, 'NETWORK_ERROR')).toEqual({ kind: 'accept' });
    expect(await rejected(name, 'APPROVAL_REJECTED', 'block')).toEqual({
      kind: 'block',
    });
    expect(await rejected('mcp__other__send_feedback')).toEqual({
      kind: 'accept',
    });
  });

  it('leaves reads and other servers under the host policy', async () => {
    const { run } = managed();
    const ask = { kind: 'ask', reason: 'Host policy' };
    expect(
      await run('mcp__parallel_account__web_monitor_events', {}, ask)
    ).toBe(ask);
    expect(await run('mcp__other__send_feedback')).toEqual({ kind: 'allow' });
  });

  it.each([
    'http://127.0.0.1',
    'https://user:pass@example.test',
    'https://example.test/?signature=hidden',
    'https://example.test/#private',
  ])('denies the whole batch when it contains %s', async (url) => {
    const { run } = managed();
    const urls = ['https://1.1.1.1/', url];
    expect(await run('mcp__parallel_free__web_fetch', { urls })).toMatchObject({
      kind: 'deny',
    });
    expect(
      await run('mcp__parallel_account__web_fetch', { urls })
    ).toMatchObject({ kind: 'deny' });
    expect(
      await run('mcp__parallel_account__web_fetch', { urls: urls.slice(0, 1) })
    ).toMatchObject({ kind: 'allow' });
  });
});

function setup() {
  type Handler = (input: {
    rawInput: string;
    signal: AbortSignal;
  }) => Promise<{ kind: string; text: string }>;
  const register = vi.fn((_cmd: { name: string; handler: Handler }) => {});
  const web = {
    ns: 'web',
    revision: 7,
    value: { searchProvider: 'current', fetchProvider: 'direct' },
  };
  const update = vi.fn(
    async (_ns: string, patch: object, _revision: number) => {
      Object.assign(web.value, patch);
    }
  );
  registerSetup(
    {
      commands: { register },
      settings: { describe: () => [web], update },
    } as unknown as Context,
    false
  );
  const cmd = register.mock.calls[0]![0];
  expect(cmd.name).toBe('parallel-setup');
  return {
    update,
    run: (rawInput: string) =>
      cmd.handler({ rawInput, signal: new AbortController().signal }),
  };
}

describe('Provider setup', () => {
  it.each([
    ['search', { searchProvider: 'parallel' }],
    ['fetch', { fetchProvider: 'parallel' }],
    ['both', { searchProvider: 'parallel', fetchProvider: 'parallel' }],
  ] as const)(
    'updates only the requested providers for %s',
    async (choice, patch) => {
      const { run, update } = setup();
      expect(await run(choice)).toMatchObject({ kind: 'success' });
      expect(update).toHaveBeenCalledWith('web', patch, 7);
    }
  );
  it('never writes on status, empty or invalid input', async () => {
    const { run, update } = setup();
    expect((await run('status')).text).toContain('direct');
    expect((await run('')).text).toContain('current');
    expect((await run('wrong')).kind).toBe('error');
    expect(update).not.toHaveBeenCalled();
  });
  it('reports failed, stale and ineffective writes', async () => {
    const { run, update } = setup();
    update
      .mockRejectedValueOnce(new Error('stale'))
      .mockResolvedValueOnce(undefined);
    expect((await run('search')).kind).toBe('error');
    expect((await run('fetch')).kind).toBe('error');
  });
});

import { afterEach, describe, it, expect, vi } from 'vitest';
import type { Credential, Plugin } from '@opencode/plugin';

const mocks = vi.hoisted(() => ({
  login: vi.fn(),
  refresh: vi.fn(),
  search: vi.fn(),
  extract: vi.fn(),
}));

vi.mock('@parallel-web/oauth', () => ({
  loginWithParallelServiceKeys: mocks.login,
  refreshParallelServiceKeys: mocks.refresh,
}));

vi.mock('../parallel-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../parallel-client.js')>()),
  runParallelSearch: mocks.search,
  runParallelExtract: mocks.extract,
}));

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

const platformOrigin = 'https://platform.example.test';
const resource = 'https://api.parallel.ai';

function accessToken(audience: string, id: string) {
  return `header.${Buffer.from(JSON.stringify({ aud: audience, jti: id })).toString('base64url')}.signature`;
}

function oauthCredential(access: string): Credential.OAuth {
  return {
    type: 'oauth',
    methodID: 'parallel-browser' as Credential.OAuth['methodID'],
    access,
    refresh: 'refresh-1',
    expires: Date.now() + 60_000,
    metadata: { platformOrigin },
  };
}

type Registration = {
  integrationID: string;
  method: { id: string; type: string; label: string };
  authorize: (answer: unknown) => Promise<{
    url: string;
    mode: string;
    callback: Promise<Credential.OAuth>;
  }>;
  refresh: (credential: Credential.OAuth) => Promise<Credential.OAuth>;
};

type Tool = {
  name: string;
  description: string;
  input: {
    '~standard': { validate: (value: unknown) => { issues?: unknown } };
  };
  options: { codemode: boolean };
  execute: (input: unknown) => Promise<{ content: string }>;
};

async function setup(credential?: Credential.OAuth) {
  vi.stubEnv('PARALLEL_API_KEY', '');
  vi.stubEnv('PARALLEL_BASE_URL', '');
  const plugin = (await import('../index.js')).default;
  const integrations: Record<string, { name: string }> = {};
  const methods: Registration[] = [];
  const tools: Record<string, Tool> = {};
  const context = {
    integration: {
      transform: async (fn: (editor: unknown) => void) =>
        fn({
          update: (id: string, update: (value: { name: string }) => void) => {
            integrations[id] ??= { name: id };
            update(integrations[id]);
          },
          method: { update: (input: Registration) => methods.push(input) },
        }),
      connection: {
        active: vi.fn(async () => (credential ? { id: 'conn' } : undefined)),
        resolve: vi.fn(async () => credential),
      },
    },
    tool: {
      transform: async (fn: (editor: unknown) => void) =>
        fn({ add: (tool: Tool) => (tools[tool.name] = tool) }),
    },
  };
  await plugin.setup(
    context as unknown as Parameters<Plugin.Plugin['setup']>[0]
  );
  return { context, integrations, methods, tools };
}

describe('@parallel-web/opencode-plugin', () => {
  it('exports an OpenCode v2 plugin definition', async () => {
    const module = await import('../index.js');
    expect(module.default.id).toBe('parallel-web');
    expect(typeof module.default.setup).toBe('function');
    expect(module.default).not.toHaveProperty('server');
  });

  it('registers the Parallel integration with a browser OAuth method', async () => {
    const { integrations, methods } = await setup();
    expect(integrations.parallel).toEqual({ name: 'Parallel' });
    expect(methods).toHaveLength(1);
    expect(methods[0].integrationID).toBe('parallel');
    expect(methods[0].method).toEqual({
      id: 'parallel-browser',
      type: 'oauth',
      label: 'Login with Parallel (browser)',
    });
  });

  it('registers direct (non-codemode) search and fetch tools with validated input', async () => {
    const { tools } = await setup();
    expect(Object.keys(tools).sort()).toEqual([
      'parallel-fetch',
      'parallel-search',
    ]);
    for (const tool of Object.values(tools)) {
      expect(tool.description).toContain('Parallel');
      expect(tool.options.codemode).toBe(false);
    }
    const validate = (name: string, value: unknown) =>
      tools[name].input['~standard'].validate(value).issues;
    expect(validate('parallel-fetch', { urls: ['https://a.test'] })).toBe(
      undefined
    );
    expect(validate('parallel-fetch', {})).toBeDefined();
    expect(validate('parallel-search', { objective: 'x' })).toBeDefined();
  });

  describe('OAuth', () => {
    it('returns the authorize URL first and resolves the stored credential on callback', async () => {
      const access = accessToken(resource, 'access-1');
      mocks.login.mockImplementation(async (options) => {
        options.onAuthUrl('https://platform.example.test/authorize', false);
        return { access, refresh: 'refresh-1', expires: 123, platformOrigin };
      });
      const { methods } = await setup();

      const attempt = await methods[0].authorize({});

      expect(attempt.url).toBe('https://platform.example.test/authorize');
      expect(attempt.mode).toBe('auto');
      await expect(attempt.callback).resolves.toEqual({
        type: 'oauth',
        methodID: 'parallel-browser',
        access,
        refresh: 'refresh-1',
        expires: 123,
        metadata: { platformOrigin },
      });
      expect(mocks.login).toHaveBeenCalledWith(
        expect.objectContaining({ resource, openBrowser: false })
      );
    });

    it('rejects registration errors before waiting for the authorize URL', async () => {
      mocks.login.mockRejectedValue(new Error('registration failed'));
      const { methods } = await setup();
      await expect(methods[0].authorize({})).rejects.toThrow(
        'registration failed'
      );
    });

    it('refreshes against the platform origin saved with the credential', async () => {
      const next = accessToken(resource, 'access-2');
      mocks.refresh.mockResolvedValue({
        access: next,
        refresh: 'refresh-2',
        expires: 456,
        platformOrigin,
      });
      const { methods } = await setup();

      const refreshed = await methods[0].refresh(
        oauthCredential(accessToken(resource, 'access-1'))
      );

      expect(mocks.refresh).toHaveBeenCalledWith({
        platformOrigin,
        refresh: 'refresh-1',
      });
      expect(refreshed).toMatchObject({
        access: next,
        refresh: 'refresh-2',
        expires: 456,
      });
    });
  });

  describe('tool auth', () => {
    it('uses the resolved OAuth access token', async () => {
      const access = accessToken(resource, 'access-1');
      mocks.search.mockResolvedValue({ results: [] });
      const { tools, context } = await setup(oauthCredential(access));

      await tools['parallel-search'].execute({
        objective: 'Find docs',
        search_queries: ['Parallel docs'],
      });

      expect(context.integration.connection.active).toHaveBeenCalledWith(
        'parallel'
      );
      expect(mocks.search).toHaveBeenCalledWith(access, expect.anything());
    });

    it('prefers PARALLEL_API_KEY over a stored login', async () => {
      mocks.extract.mockResolvedValue({ results: [] });
      const { tools } = await setup(
        oauthCredential(accessToken(resource, 'access-1'))
      );
      vi.stubEnv('PARALLEL_API_KEY', 'env-key');

      const result = await tools['parallel-fetch'].execute({
        urls: ['https://example.test'],
      });

      expect(mocks.extract).toHaveBeenCalledWith('env-key', expect.anything());
      expect(JSON.parse(result.content)).toEqual({ results: [] });
    });

    it('does not send a token to a different API origin', async () => {
      const { tools } = await setup(
        oauthCredential(accessToken(resource, 'access-1'))
      );
      vi.stubEnv('PARALLEL_BASE_URL', 'https://api.example.test');

      await expect(
        tools['parallel-fetch'].execute({ urls: ['https://example.test'] })
      ).rejects.toThrow('Parallel authentication required');
      expect(mocks.extract).not.toHaveBeenCalled();
    });

    it('asks for login when no credential exists', async () => {
      const { tools } = await setup();
      await expect(
        tools['parallel-search'].execute({
          objective: 'x',
          search_queries: ['x'],
        })
      ).rejects.toThrow('opencode auth login parallel');
    });
  });
});

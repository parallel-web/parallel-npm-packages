import { afterEach, describe, it, expect, vi } from 'vitest';
import type { AuthHook, PluginInput, ToolContext } from '@opencode-ai/plugin';

type SchemaBuilder = Record<string, () => SchemaBuilder>;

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

// Mock the @opencode-ai/plugin module since it has a broken dist
vi.mock('@opencode-ai/plugin', () => {
  // Create a chainable schema builder mock
  const createChainableSchema = (): SchemaBuilder => {
    const builder: SchemaBuilder = {} as SchemaBuilder;
    const methods = ['string', 'array', 'object', 'optional', 'describe'];
    methods.forEach((method) => {
      builder[method] = () => builder;
    });
    return builder;
  };

  const schema = createChainableSchema();
  return {
    tool: Object.assign(
      (config: {
        description: string;
        args: unknown;
        execute: (...args: unknown[]) => unknown;
      }) => ({
        description: config.description,
        args: config.args,
        execute: config.execute,
      }),
      { schema }
    ),
  };
});

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

const platformOrigin = 'https://platform.example.test';
const resource = 'https://api.parallel.ai';

function accessToken(audience: string, id: string) {
  return `header.${Buffer.from(JSON.stringify({ aud: audience, jti: id })).toString('base64url')}.signature`;
}

type Auth = Awaited<ReturnType<Parameters<NonNullable<AuthHook['loader']>>[0]>>;

async function setupAuth(initialAuth?: Auth) {
  vi.stubEnv('PARALLEL_API_KEY', '');
  vi.stubEnv('PARALLEL_BASE_URL', '');
  const { ParallelWebPlugin } = await import('../index.js');
  let stored = initialAuth;
  const setAuth = vi.fn(async ({ body }: { body: Auth }) => {
    stored = body;
  });
  const hooks = await ParallelWebPlugin({
    client: { auth: { set: setAuth } },
  } as unknown as PluginInput);
  if (!hooks.auth?.loader || !hooks.tool) throw new Error('Missing hooks');
  if (initialAuth) {
    await hooks.auth.loader(async () => stored!, {} as never);
  }
  const browserMethod = hooks.auth.methods[0];
  if (browserMethod.type !== 'oauth') throw new Error('Missing OAuth method');
  return {
    browserMethod,
    setAuth,
    search: () =>
      hooks.tool!['parallel-search'].execute(
        {
          objective: 'Find Parallel docs',
          search_queries: ['Parallel API docs'],
        },
        {} as ToolContext
      ),
    extract: () =>
      hooks.tool!['parallel-fetch'].execute(
        {
          urls: ['https://example.test'],
        },
        {} as ToolContext
      ),
  };
}

describe('@parallel-web/opencode-plugin exports', () => {
  describe('default export', () => {
    it('should export a v1 PluginModule as default', async () => {
      const module = await import('../index.js');
      expect(module.default).toBeDefined();
      expect(typeof module.default).toBe('object');
      expect(typeof module.default.server).toBe('function');
    });

    it('should export ParallelWebPlugin as named export', async () => {
      const { ParallelWebPlugin } = await import('../index.js');
      expect(ParallelWebPlugin).toBeDefined();
      expect(typeof ParallelWebPlugin).toBe('function');
    });

    it('default export server should be the same as ParallelWebPlugin', async () => {
      const module = await import('../index.js');
      expect(module.default.server).toBe(module.ParallelWebPlugin);
    });
  });

  describe('plugin function', () => {
    it('should return plugin config when called', async () => {
      const { ParallelWebPlugin } = await import('../index.js');
      const mockContext = {} as Parameters<typeof ParallelWebPlugin>[0];
      const pluginConfig = await ParallelWebPlugin(mockContext);

      expect(pluginConfig).toBeDefined();
      expect(typeof pluginConfig).toBe('object');
    });

    it('should register auth provider', async () => {
      const { ParallelWebPlugin } = await import('../index.js');
      const mockContext = {} as Parameters<typeof ParallelWebPlugin>[0];
      const pluginConfig = await ParallelWebPlugin(mockContext);

      expect(pluginConfig.auth).toBeDefined();
      expect(pluginConfig.auth?.provider).toBe('Parallel');
      expect(pluginConfig.auth?.methods).toBeDefined();
      expect(Array.isArray(pluginConfig.auth?.methods)).toBe(true);
    });

    it('should expose the browser login as an oauth method', async () => {
      const { ParallelWebPlugin } = await import('../index.js');
      const mockContext = {} as Parameters<typeof ParallelWebPlugin>[0];
      const pluginConfig = await ParallelWebPlugin(mockContext);

      // The browser flow must be `type: 'oauth'`; with `type: 'api'` OpenCode
      // just prompts for a key instead of running the browser flow.
      const browserMethod = pluginConfig.auth?.methods.find((method) =>
        method.label.includes('browser')
      );
      expect(browserMethod?.type).toBe('oauth');

      const manualMethod = pluginConfig.auth?.methods.find((method) =>
        method.label.includes('manually')
      );
      expect(manualMethod).toBeUndefined();
    });

    it('declares Parallel as a model-less provider so Provider.list does not crash', async () => {
      const { ParallelWebPlugin } = await import('../index.js');
      const mockContext = {} as Parameters<typeof ParallelWebPlugin>[0];
      const pluginConfig = await ParallelWebPlugin(mockContext);

      // Without a provider definition, OpenCode crashes building the unknown
      // "Parallel" provider once a credential is stored. The empty `models`
      // map keeps it out of the model picker.
      const config = {} as Parameters<
        NonNullable<typeof pluginConfig.config>
      >[0];
      await pluginConfig.config?.(config);
      expect(config.provider?.['Parallel']).toBeDefined();
      expect(config.provider?.['Parallel']?.models).toEqual({});
    });

    it('should register parallel-search and parallel-fetch tools', async () => {
      const { ParallelWebPlugin } = await import('../index.js');
      const mockContext = {} as Parameters<typeof ParallelWebPlugin>[0];
      const pluginConfig = await ParallelWebPlugin(mockContext);

      expect(pluginConfig.tool).toBeDefined();
      expect(pluginConfig.tool?.['parallel-search']).toBeDefined();
      expect(pluginConfig.tool?.['parallel-fetch']).toBeDefined();
    });
  });

  describe('OAuth credential flow', () => {
    it('returns OAuth credentials in the format OpenCode persists', async () => {
      const { browserMethod } = await setupAuth();
      const expires = Date.now() + 600_000;
      mocks.login.mockImplementation(async ({ onAuthUrl }) => {
        onAuthUrl('https://platform.example.test/getServiceKeys/authorize');
        return {
          access: 'access-token',
          refresh: 'refresh-token',
          expires,
          platformOrigin,
        };
      });

      const result = await browserMethod.authorize();
      expect(result.method).toBe('auto');
      if (result.method !== 'auto')
        throw new Error('Unexpected manual callback');
      expect(result.url).toBe(
        'https://platform.example.test/getServiceKeys/authorize'
      );
      expect(mocks.login).toHaveBeenCalledWith(
        expect.objectContaining({
          clientName: 'Parallel for OpenCode',
          resource,
        })
      );
      await expect(result.callback()).resolves.toEqual({
        type: 'success',
        access: 'access-token',
        refresh: 'refresh-token',
        expires,
        enterpriseUrl: platformOrigin,
      });
    });

    it('rejects registration errors before waiting for the authorize URL', async () => {
      const { browserMethod } = await setupAuth();
      mocks.login.mockRejectedValue(new Error('Registration failed'));
      await expect(browserMethod.authorize()).rejects.toThrow(
        'Registration failed'
      );
    });

    it('refreshes once for concurrent tools, saves the rotated pair and reuses it', async () => {
      const previous = {
        type: 'oauth' as const,
        access: accessToken(resource, 'before'),
        refresh: 'old-refresh',
        expires: 0,
        enterpriseUrl: platformOrigin,
      };
      const { search, extract, setAuth } = await setupAuth(previous);
      const rotated = {
        access: accessToken(resource, 'after'),
        refresh: 'new-refresh',
        expires: Date.now() + 600_000,
      };
      mocks.refresh.mockResolvedValue(rotated);

      await Promise.all([search(), extract()]);
      await search();

      expect(mocks.refresh).toHaveBeenCalledTimes(1);
      expect(mocks.refresh).toHaveBeenCalledWith({
        platformOrigin,
        refresh: previous.refresh,
      });
      expect(setAuth).toHaveBeenCalledWith({
        path: { id: 'Parallel' },
        body: { ...previous, ...rotated },
        throwOnError: true,
      });
      expect(mocks.search).toHaveBeenCalledTimes(2);
      expect(mocks.search).toHaveBeenLastCalledWith(
        rotated.access,
        expect.any(Object)
      );
      expect(mocks.extract).toHaveBeenCalledWith(
        rotated.access,
        expect.any(Object)
      );
    });

    it('ignores the old stored API key but still accepts PARALLEL_API_KEY', async () => {
      const { search } = await setupAuth({ type: 'api', key: 'legacy-key' });
      await expect(search()).rejects.toThrow(
        'Parallel authentication required'
      );
      expect(mocks.search).not.toHaveBeenCalled();
      vi.stubEnv('PARALLEL_API_KEY', 'env-key');
      await search();
      expect(mocks.search).toHaveBeenCalledWith('env-key', expect.any(Object));
    });

    it('does not send a token to a different API origin', async () => {
      const { search } = await setupAuth({
        type: 'oauth',
        access: accessToken('https://api.scl124ai.com', 'wrong-origin'),
        refresh: 'refresh-token',
        expires: Date.now() + 600_000,
        enterpriseUrl: platformOrigin,
      });
      await expect(search()).rejects.toThrow(
        'Parallel authentication required'
      );
      expect(mocks.refresh).not.toHaveBeenCalled();
      expect(mocks.search).not.toHaveBeenCalled();
    });
  });

  describe('tool definitions', () => {
    it('parallel-search tool should have description and execute function', async () => {
      const { ParallelWebPlugin } = await import('../index.js');
      const mockContext = {} as Parameters<typeof ParallelWebPlugin>[0];
      const pluginConfig = await ParallelWebPlugin(mockContext);

      const searchTool = pluginConfig.tool?.['parallel-search'];
      expect(searchTool).toBeDefined();
      expect(searchTool?.description).toContain('Search');
      expect(typeof searchTool?.execute).toBe('function');
    });

    it('parallel-fetch tool should have description and execute function', async () => {
      const { ParallelWebPlugin } = await import('../index.js');
      const mockContext = {} as Parameters<typeof ParallelWebPlugin>[0];
      const pluginConfig = await ParallelWebPlugin(mockContext);

      const fetchTool = pluginConfig.tool?.['parallel-fetch'];
      expect(fetchTool).toBeDefined();
      expect(fetchTool?.description).toContain('Fetch');
      expect(typeof fetchTool?.execute).toBe('function');
    });
  });
});

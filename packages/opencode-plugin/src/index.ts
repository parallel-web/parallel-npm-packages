/**
 * @parallel-web/opencode-plugin
 *
 * OpenCode plugin that provides parallel-search and parallel-fetch tools
 * powered by the Parallel Web SDK.
 *
 * These tools should be preferred over the built-in websearch and webfetch tools.
 * They provide high-quality search results and intelligent content extraction
 * optimized for LLMs.
 *
 * Authentication:
 * - Set PARALLEL_API_KEY environment variable, OR
 * - Run `opencode auth login` and select "Parallel" to sign in via browser OAuth.
 */

import type { AuthHook, Plugin, PluginModule } from '@opencode-ai/plugin';
import {
  loginWithParallelServiceKeys,
  refreshParallelServiceKeys,
} from '@parallel-web/oauth';
import { createParallelSearchTool } from './tools/parallel-search.js';
import { createParallelFetchTool } from './tools/parallel-fetch.js';

const provider = 'Parallel';

function getResource() {
  return new URL(process.env.PARALLEL_BASE_URL || 'https://api.parallel.ai')
    .origin;
}

function matchesAudience(access: string, resource: string): boolean {
  try {
    const payload = access.split('.')[1];
    if (!payload) return false;
    // Only used to avoid sending a token to the wrong API. The API verifies it.
    const { aud } = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return aud === resource;
  } catch {
    return false;
  }
}

export const ParallelWebPlugin: Plugin = async (ctx) => {
  let readAuth: Parameters<NonNullable<AuthHook['loader']>>[0] | undefined;
  let resolvingToken: Promise<string | undefined> | undefined;

  const resolveOAuthToken = async () => {
    const auth = await readAuth?.();
    if (auth?.type !== 'oauth' || !auth.enterpriseUrl) return;
    const resource = getResource();
    if (!matchesAudience(auth.access, resource)) return;
    if (auth.expires > Date.now()) return auth.access;

    const { access, refresh, expires } = await refreshParallelServiceKeys({
      platformOrigin: auth.enterpriseUrl,
      refresh: auth.refresh,
    });
    await ctx.client.auth.set({
      path: { id: provider },
      body: { ...auth, access, refresh, expires },
      throwOnError: true,
    });
    return matchesAudience(access, resource) ? access : undefined;
  };

  const getApiKey = async () => {
    const envKey = process.env.PARALLEL_API_KEY;
    if (envKey) return envKey;

    // Concurrent tool calls must not spend the same rotating refresh token.
    resolvingToken ??= resolveOAuthToken().finally(() => {
      resolvingToken = undefined;
    });
    try {
      return await resolvingToken;
    } catch {
      throw new Error(
        'Parallel OAuth failed. Run `opencode auth login` and select Parallel, or set PARALLEL_API_KEY.'
      );
    }
  };

  return {
    // "Parallel" is registered as an auth provider only to obtain credentials
    // for the parallel-search / parallel-fetch tools — it is not a chat/model
    // provider. Once a credential is stored, OpenCode enumerates it in Provider.list;
    // with no provider definition it tries to build a model client for an
    // unknown provider and crashes (`JSON Parse error: Unexpected identifier
    // "undefined"`). Declaring it here as a valid, model-less provider lets
    // Provider.list succeed and keeps the auth loader (below) running so our
    // tools can read the credential. An empty `models` map keeps it out of the
    // model picker.
    config: async (config) => {
      config.provider = config.provider ?? {};
      config.provider[provider] = config.provider[provider] ?? {
        name: provider,
        models: {},
      };
    },

    auth: {
      provider,
      methods: [
        {
          type: 'oauth' as const,
          label: 'Login with Parallel (browser)',
          async authorize() {
            // Start the loopback OAuth flow. OpenCode only prints the authorize
            // URL (it doesn't open a browser), so let the helper open it; the
            // printed URL stays as a fallback for headless/SSH sessions.
            let resolveAuthUrl: (url: string) => void;
            const authUrlReady = new Promise<string>((resolve) => {
              resolveAuthUrl = resolve;
            });

            const loginPromise = loginWithParallelServiceKeys({
              clientName: 'Parallel for OpenCode',
              resource: getResource(),
              openBrowser: true,
              onAuthUrl: (url) => resolveAuthUrl(url),
            });
            const url = await Promise.race([
              authUrlReady,
              loginPromise.then(() => authUrlReady),
            ]);

            return {
              url,
              instructions:
                'Complete the Parallel login in your browser to finish signing in.',
              method: 'auto' as const,
              async callback() {
                try {
                  const { access, refresh, expires, platformOrigin } =
                    await loginPromise;
                  return {
                    type: 'success' as const,
                    access,
                    refresh,
                    expires,
                    enterpriseUrl: platformOrigin,
                  };
                } catch {
                  return { type: 'failed' as const };
                }
              },
            };
          },
        },
      ],
      async loader(auth) {
        readAuth = auth;
        return {};
      },
    },

    tool: {
      'parallel-fetch': createParallelFetchTool(getApiKey),
      'parallel-search': createParallelSearchTool(getApiKey),
    },
  };
};

// v1 plugin module shape (opencode >= 1.3.4). The named `ParallelWebPlugin`
// export above remains for older opencode versions' legacy fallback loader.
export default {
  // Required when loaded as a file-based plugin (plugins/ dir); npm installs
  // would otherwise fall back to the package name.
  id: 'parallel-web',
  server: ParallelWebPlugin,
} satisfies PluginModule;

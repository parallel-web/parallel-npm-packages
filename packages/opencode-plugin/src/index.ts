import type { Credential, Plugin } from '@opencode/plugin';
import {
  loginWithParallelServiceKeys,
  refreshParallelServiceKeys,
  type ServiceKeyCredentials,
} from '@parallel-web/oauth';
import { createParallelSearchTool } from './tools/parallel-search.js';
import { createParallelFetchTool } from './tools/parallel-fetch.js';

export const INTEGRATION_ID = 'parallel';
export const OAUTH_METHOD_ID = 'parallel-browser';

function getResource() {
  return new URL(process.env.PARALLEL_BASE_URL || 'https://api.parallel.ai')
    .origin;
}

function matchesAudience(access: string, resource: string): boolean {
  try {
    const payload = access.split('.')[1];
    if (!payload) return false;
    const { aud } = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return aud === resource;
  } catch {
    return false;
  }
}

function toCredential(keys: ServiceKeyCredentials): Credential.OAuth {
  return {
    type: 'oauth',
    methodID: OAUTH_METHOD_ID as Credential.OAuth['methodID'],
    access: keys.access,
    refresh: keys.refresh,
    expires: keys.expires,
    metadata: { platformOrigin: keys.platformOrigin },
  };
}

function platformOriginOf(credential: Credential.OAuth) {
  const origin = credential.metadata?.platformOrigin;
  if (typeof origin !== 'string' || !origin) {
    throw new Error('Parallel credential is missing its platform origin.');
  }
  return origin;
}

export const ParallelWebPlugin: Plugin.Plugin = {
  id: 'parallel-web',
  async setup(ctx) {
    const resolveOAuthToken = async () => {
      const connection =
        await ctx.integration.connection.active(INTEGRATION_ID);
      if (!connection) return;
      // OpenCode refreshes expiring credentials through the method's refresh.
      const credential = await ctx.integration.connection.resolve(connection);
      if (credential?.type !== 'oauth') return;
      return matchesAudience(credential.access, getResource())
        ? credential.access
        : undefined;
    };

    const getApiKey = async () => {
      const envKey = process.env.PARALLEL_API_KEY;
      if (envKey) return envKey;
      try {
        return await resolveOAuthToken();
      } catch {
        throw new Error(
          'Parallel OAuth failed. Run `opencode auth login parallel`, or set PARALLEL_API_KEY.'
        );
      }
    };

    await ctx.integration.transform((editor) => {
      editor.update(INTEGRATION_ID, (integration) => {
        integration.name = 'Parallel';
      });
      editor.method.update({
        integrationID: INTEGRATION_ID,
        method: {
          id: OAUTH_METHOD_ID,
          type: 'oauth',
          label: 'Login with Parallel (browser)',
        },
        async authorize() {
          let resolveAuthUrl: (url: string) => void = () => {};
          const authUrl = new Promise<string>((resolve) => {
            resolveAuthUrl = resolve;
          });
          const login = loginWithParallelServiceKeys({
            clientName: 'Parallel for OpenCode',
            resource: getResource(),
            // OpenCode opens the returned URL itself in interactive terminals.
            openBrowser: false,
            onAuthUrl: (url) => resolveAuthUrl(url),
          });
          const url = await Promise.race([authUrl, login.then(() => authUrl)]);
          return {
            url,
            instructions:
              'Complete the Parallel login in your browser to finish signing in.',
            mode: 'auto' as const,
            callback: login.then(toCredential),
          };
        },
        async refresh(credential) {
          return toCredential(
            await refreshParallelServiceKeys({
              platformOrigin: platformOriginOf(credential),
              refresh: credential.refresh,
            })
          );
        },
      });
    });

    await ctx.tool.transform((tools) => {
      tools.add(createParallelFetchTool(getApiKey));
      tools.add(createParallelSearchTool(getApiKey));
    });
  },
};

export default ParallelWebPlugin;

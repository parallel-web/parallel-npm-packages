import type {
  ExtensionAPI,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent';
import type {
  ApiKeyCredential,
  AuthContext,
  AuthResult,
  OAuthCredential,
  Provider,
  ProviderAuthInteraction,
} from '@earendil-works/pi-ai';
import {
  loginWithParallelServiceKeys,
  refreshParallelServiceKeys,
} from '@parallel-web/oauth';
import { getParallelApiBaseUrl } from './parallel-client.js';

/** Provider id under which Pi stores the Parallel credential in its auth store. */
export const PARALLEL_PROVIDER = 'parallel';

const API_KEY_ENV_VAR = 'PARALLEL_API_KEY';

async function loginToParallel(
  interaction: ProviderAuthInteraction
): Promise<OAuthCredential> {
  interaction.signal.throwIfAborted();

  const resource = new URL(getParallelApiBaseUrl()).origin;
  const credentials = await loginWithParallelServiceKeys({
    clientName: 'Parallel for Pi',
    resource,
    signal: interaction.signal,
    openBrowser: false,
    onAuthUrl: (url) => {
      interaction.notify({
        type: 'auth_url',
        url,
        instructions: 'Opening Parallel login in your browser.',
      });
    },
    promptForCallback: async (authUrl) => {
      try {
        return await interaction.prompt({
          type: 'manual_code',
          message: 'Paste the Parallel callback URL from your browser',
          placeholder: authUrl,
          signal: interaction.signal,
        });
      } catch {
        // Cancelled or aborted: abort the login rather than keep waiting.
        return undefined;
      }
    },
  });

  interaction.signal.throwIfAborted();
  return { type: 'oauth', ...credentials, resource };
}

function getCredentialResource(credential: OAuthCredential) {
  const { resource } = credential;
  if (
    typeof resource !== 'string' ||
    resource !== new URL(getParallelApiBaseUrl()).origin
  ) {
    throw new Error(
      'Parallel OAuth credential is for a different API origin. Run `/login parallel` to sign in again.'
    );
  }
  return resource;
}

async function refreshParallelAuth(
  credential: OAuthCredential,
  signal: AbortSignal
): Promise<OAuthCredential> {
  const resource = getCredentialResource(credential);
  const { clientId, platformOrigin, refresh } = credential;
  if (typeof clientId !== 'string' || typeof platformOrigin !== 'string') {
    throw new Error(
      'Invalid Parallel OAuth credential. Run `/login parallel` to sign in again.'
    );
  }
  return {
    type: 'oauth',
    ...(await refreshParallelServiceKeys(
      { clientId, platformOrigin, refresh },
      signal
    )),
    resource,
  };
}

async function resolveParallelAuth(input: {
  ctx: AuthContext;
  credential?: ApiKeyCredential;
  signal: AbortSignal;
}): Promise<AuthResult | undefined> {
  input.signal.throwIfAborted();

  if (input.credential?.key) {
    return {
      auth: { apiKey: input.credential.key },
      source: 'stored credential',
    };
  }

  const envApiKey = await input.ctx.env(API_KEY_ENV_VAR);
  return envApiKey
    ? { auth: { apiKey: envApiKey }, source: API_KEY_ENV_VAR }
    : undefined;
}

/**
 * This provider only carries credentials. Pi owns auth.json, the login/logout
 * flows and environment fallback; every web tool reuses the resolved key.
 */
function createParallelProvider(): Provider {
  return {
    id: PARALLEL_PROVIDER,
    name: 'Parallel',
    auth: {
      apiKey: {
        name: 'Parallel',
        resolve: resolveParallelAuth,
      },
      oauth: {
        name: 'Parallel',
        login: loginToParallel,
        refresh: refreshParallelAuth,
        toAuth: async (credential) => {
          getCredentialResource(credential);
          return { apiKey: credential.access };
        },
      },
    },
    getModels: () => [],
    stream() {
      throw new Error('The Parallel provider does not serve models.');
    },
    streamSimple() {
      throw new Error('The Parallel provider does not serve models.');
    },
  };
}

export function registerParallelAuthProvider(pi: ExtensionAPI) {
  pi.registerProvider(createParallelProvider());
}

export async function getParallelApiKey(ctx: ExtensionContext) {
  return await ctx.modelRegistry.getApiKeyForProvider(PARALLEL_PROVIDER);
}

/** Structural mirror of Pi's AuthStatus, which it does not export from its root. */
export type ParallelAuthStatus = {
  configured: boolean;
  source?: string;
  label?: string;
};

export function getParallelAuthStatus(
  ctx: ExtensionContext
): ParallelAuthStatus {
  return ctx.modelRegistry.getProviderAuthStatus(PARALLEL_PROVIDER);
}

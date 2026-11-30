import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';

const DEFAULT_PLATFORM_ORIGIN = 'https://platform.parallel.ai';
const DEFAULT_CALLBACK_TIMEOUT_MS = 120_000;
/** Loopback host the local OAuth callback server binds to. */
const LOOPBACK_HOST = '127.0.0.1';

export interface LoginWithParallelOptions {
  /** Override the platform origin. Defaults to PARALLEL_PLATFORM_URL or https://platform.parallel.ai. */
  platformOrigin?: string;
  /** Milliseconds to wait for the browser callback before giving up. */
  callbackTimeoutMs?: number;
  /** Whether to attempt to open the auth URL in the user's default browser. Default true. */
  openBrowser?: boolean;
  /** Invoked once the auth URL is known, before waiting on the callback. */
  onAuthUrl?: (authUrl: string, browserOpened: boolean) => void;
  /**
   * Called if the loopback callback times out, to ask the user to paste the
   * callback URL manually. Should return undefined to abort.
   */
  promptForCallback?: (authUrl: string) => Promise<string | undefined>;
}

export interface LoginWithParallelResult {
  apiKey: string;
}

export interface ServiceKeyCredentials {
  access: string;
  refresh: string;
  expires: number;
  clientId: string;
  platformOrigin: string;
}

function resolvePlatformOrigin(override?: string) {
  const raw =
    override ?? process.env.PARALLEL_PLATFORM_URL ?? DEFAULT_PLATFORM_ORIGIN;
  return raw.replace(/\/$/, '');
}

function toBase64Url(value: Buffer) {
  return value
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function generatePkce() {
  const verifier = toBase64Url(randomBytes(32));
  const challenge = toBase64Url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

function openExternalUrl(url: string) {
  try {
    if (process.platform === 'darwin') {
      const child = spawn('open', [url], { detached: true, stdio: 'ignore' });
      child.unref();
      return true;
    }
    if (process.platform === 'win32') {
      const child = spawn('cmd', ['/c', 'start', '', url], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
      return true;
    }
    const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function writeCallbackResponse(
  res: ServerResponse,
  statusCode: number,
  body: string
) {
  res.writeHead(statusCode, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><html><body><p>${body}</p></body></html>`);
}

async function startCallbackListener() {
  let resolveCallback: ((value: string) => void) | undefined;
  let rejectCallback: ((reason?: unknown) => void) | undefined;

  const callbackUrlPromise = new Promise<string>((resolve, reject) => {
    resolveCallback = resolve;
    rejectCallback = reject;
  });

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const requestUrl = req.url ?? '/';
    const callbackUrl = `${callbackOrigin}${requestUrl}`;
    const url = new URL(callbackUrl);

    if (url.pathname !== '/callback') {
      writeCallbackResponse(res, 404, 'Not found.');
      return;
    }

    if (url.searchParams.get('error')) {
      writeCallbackResponse(
        res,
        400,
        'Parallel login was denied. You can close this tab.'
      );
    } else {
      writeCallbackResponse(
        res,
        200,
        'Parallel login completed. You can close this tab.'
      );
    }

    resolveCallback?.(callbackUrl);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, LOOPBACK_HOST, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  const callbackOrigin = `http://${LOOPBACK_HOST}:${address.port}`;
  const redirectUri = `${callbackOrigin}/callback`;

  return {
    redirectUri,
    async waitForCallbackUrl(timeoutMs = DEFAULT_CALLBACK_TIMEOUT_MS) {
      const timer = setTimeout(() => {
        rejectCallback?.(new Error('Parallel login timed out.'));
      }, timeoutMs);
      try {
        return await callbackUrlPromise;
      } finally {
        clearTimeout(timer);
      }
    },
    async close() {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}

type AuthorizationCode = {
  platformOrigin: string;
  params: URLSearchParams;
  clientId: string;
};

async function exchangeCodeForApiKey({
  platformOrigin,
  params,
}: AuthorizationCode) {
  const response = await fetch(`${platformOrigin}/getKeys/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params,
  });

  if (!response.ok) {
    throw new Error(`Parallel token exchange failed: ${await response.text()}`);
  }

  const payload = (await response.json()) as { access_token?: string };
  if (!payload.access_token) {
    throw new Error('Parallel token exchange did not return an API key.');
  }
  return payload.access_token;
}

/**
 * Runs the legacy PKCE OAuth flow against platform.parallel.ai and returns a
 * long-lived API key. Storage of that key is the caller's responsibility.
 */
export async function loginWithParallel(
  opts: LoginWithParallelOptions = {}
): Promise<LoginWithParallelResult> {
  return runAuthorizationCodeFlow(opts, async (code) => ({
    apiKey: await exchangeCodeForApiKey(code),
  }));
}

function serviceTokenEndpoint(platformOrigin: string) {
  return `${platformOrigin}/getServiceKeys/token`;
}

async function exchangeServiceTokens(
  platformOrigin: string,
  clientId: string,
  params: URLSearchParams,
  signal?: AbortSignal
): Promise<ServiceKeyCredentials> {
  const response = await fetch(serviceTokenEndpoint(platformOrigin), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params,
    signal,
  });
  if (!response.ok) {
    throw new Error(
      `Parallel OAuth token request failed (HTTP ${response.status}).`
    );
  }
  const {
    access_token: access,
    refresh_token: refresh,
    expires_in: expiresIn,
  } = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (
    typeof access !== 'string' ||
    !access ||
    typeof refresh !== 'string' ||
    !refresh ||
    typeof expiresIn !== 'number' ||
    !Number.isFinite(expiresIn) ||
    expiresIn <= 0
  ) {
    throw new Error(
      'Parallel token exchange did not return valid OAuth credentials.'
    );
  }
  return {
    access,
    refresh,
    expires: Date.now() + expiresIn * 1000,
    clientId,
    platformOrigin,
  };
}

export function loginWithParallelServiceKeys(
  opts: LoginWithParallelOptions & {
    clientName: string;
    resource: string;
    signal?: AbortSignal;
  }
): Promise<ServiceKeyCredentials> {
  return runAuthorizationCodeFlow(
    opts,
    ({ platformOrigin, clientId, params }) =>
      exchangeServiceTokens(platformOrigin, clientId, params, opts.signal),
    opts
  );
}

export function refreshParallelServiceKeys(
  credentials: Pick<
    ServiceKeyCredentials,
    'refresh' | 'clientId' | 'platformOrigin'
  >,
  signal?: AbortSignal
): Promise<ServiceKeyCredentials> {
  const { refresh, clientId, platformOrigin } = credentials;
  return exchangeServiceTokens(
    platformOrigin,
    clientId,
    new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: refresh,
    }),
    signal
  );
}

async function registerServiceClient(
  platformOrigin: string,
  redirectUri: string,
  clientName: string,
  signal?: AbortSignal
) {
  const response = await fetch(`${platformOrigin}/getServiceKeys/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_method: 'none',
    }),
    signal,
  });
  if (!response.ok) {
    throw new Error(
      `Parallel OAuth client registration failed (HTTP ${response.status}).`
    );
  }
  const { client_id: clientId } = (await response.json()) as {
    client_id?: string;
  };
  if (typeof clientId !== 'string' || !clientId) {
    throw new Error(
      'Parallel OAuth client registration did not return a client ID.'
    );
  }
  return clientId;
}

async function runAuthorizationCodeFlow<T>(
  opts: LoginWithParallelOptions,
  exchange: (code: AuthorizationCode) => Promise<T>,
  service?: { clientName: string; resource: string; signal?: AbortSignal }
): Promise<T> {
  const platformOrigin = resolvePlatformOrigin(opts.platformOrigin);
  const callbackListener = await startCallbackListener();
  const { verifier, challenge } = generatePkce();
  const state = randomUUID();

  try {
    const { redirectUri } = callbackListener;
    const clientId = service
      ? await registerServiceClient(
          platformOrigin,
          redirectUri,
          service.clientName,
          service.signal
        )
      : new URL(redirectUri).hostname;
    const path = service ? '/getServiceKeys/authorize' : '/getKeys/authorize';
    const authUrl = new URL(`${platformOrigin}${path}`);
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', service ? '*' : 'key:read');
    if (service) authUrl.searchParams.set('resource', service.resource);
    authUrl.searchParams.set('code_challenge', challenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('state', state);

    const browserOpened =
      opts.openBrowser === false ? false : openExternalUrl(authUrl.toString());

    opts.onAuthUrl?.(authUrl.toString(), browserOpened);

    let callbackUrl: string | undefined;
    try {
      callbackUrl = await callbackListener.waitForCallbackUrl(
        opts.callbackTimeoutMs
      );
    } catch {
      callbackUrl = await opts.promptForCallback?.(authUrl.toString());
    }

    if (!callbackUrl) {
      throw new Error('Parallel login was not completed.');
    }

    const url = new URL(callbackUrl);
    if (url.searchParams.get('state') !== state) {
      throw new Error('Parallel login state check failed.');
    }
    if (url.searchParams.get('error')) {
      throw new Error(
        `Parallel login failed: ${url.searchParams.get('error_description') ?? url.searchParams.get('error')}`
      );
    }

    const code = url.searchParams.get('code');
    if (!code) {
      throw new Error(
        'Parallel login callback did not include an authorization code.'
      );
    }

    const params = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    });
    if (service) params.set('resource', service.resource);
    return await exchange({ platformOrigin, clientId, params });
  } finally {
    await callbackListener.close();
  }
}

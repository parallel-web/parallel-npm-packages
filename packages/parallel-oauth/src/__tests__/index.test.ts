import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { get } from 'node:http';
import { connect, type Socket } from 'node:net';
import {
  loginWithParallelServiceKeys,
  refreshParallelServiceKeys,
} from '../index.js';

const PLATFORM_ORIGIN = 'https://example.test';
const resource = 'https://api.parallel.ai';
const tokenPayload = {
  access_token: 'access-token',
  refresh_token: 'refresh-token',
  expires_in: 600,
};
const loginOptions = {
  platformOrigin: PLATFORM_ORIGIN,
  openBrowser: false,
  clientName: 'Parallel for Pi',
  resource,
};

/**
 * Hits the local callback server the flow spins up. Uses node:http directly so
 * it is not affected by tests that stub the global `fetch`.
 */
function hitCallback(callbackUrl: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = get(callbackUrl, (res) => {
      res.resume();
      res.on('end', () => resolve());
    });
    req.on('error', reject);
  });
}

function toBase64Url(value: Buffer) {
  return value
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

/** Builds a successful token-exchange fetch mock and installs it globally. */
function stubTokenExchange() {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ client_id: 'pi-client' }))
    .mockResolvedValueOnce(Response.json(tokenPayload));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/**
 * Drives the flow to completion by replying to the callback the way the
 * platform would. `respond` receives the parsed authorize URL and returns the
 * query string appended to the redirect URI.
 */
async function login(respond: (authUrl: URL) => string) {
  return loginWithParallelServiceKeys({
    ...loginOptions,
    onAuthUrl: (rawUrl) => {
      const authUrl = new URL(rawUrl);
      const redirectUri = authUrl.searchParams.get('redirect_uri');
      if (!redirectUri) throw new Error('missing redirect_uri');
      void hitCallback(`${redirectUri}${respond(authUrl)}`);
    },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Service Keys OAuth', () => {
  it('registers the loopback redirect and exchanges a PKCE code for product API tokens', async () => {
    const fetchMock = stubTokenExchange();
    let authUrl: URL | undefined;
    const start = Date.now();

    const result = await loginWithParallelServiceKeys({
      ...loginOptions,
      onAuthUrl: (url) => {
        authUrl = new URL(url);
        void hitCallback(
          `${authUrl.searchParams.get('redirect_uri')}?code=abc&state=${authUrl.searchParams.get('state')}`
        );
      },
    });

    expect(authUrl!.origin + authUrl!.pathname).toBe(
      `${PLATFORM_ORIGIN}/getServiceKeys/authorize`
    );
    const authorize = authUrl!.searchParams;
    expect(authorize.get('response_type')).toBe('code');
    expect(authorize.get('code_challenge_method')).toBe('S256');
    expect(authorize.get('state')).toBeTruthy();
    expect(authorize.get('redirect_uri')).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/callback$/
    );
    expect(authorize.get('client_id')).toBe('pi-client');
    expect(authorize.get('scope')).toBe('*');
    expect(authorize.get('resource')).toBe(resource);
    const [[registerUrl, registration], [tokenUrl, exchange]] =
      fetchMock.mock.calls;
    expect(registerUrl).toBe(`${PLATFORM_ORIGIN}/getServiceKeys/register`);
    expect(JSON.parse(registration?.body as string)).toEqual({
      client_name: 'Parallel for Pi',
      redirect_uris: [authorize.get('redirect_uri')],
      grant_types: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_method: 'none',
    });
    expect(tokenUrl).toBe(`${PLATFORM_ORIGIN}/getServiceKeys/token`);
    const params = exchange?.body as URLSearchParams;
    expect(Object.fromEntries(params)).toMatchObject({
      grant_type: 'authorization_code',
      code: 'abc',
      client_id: 'pi-client',
      redirect_uri: authorize.get('redirect_uri'),
      resource,
    });
    expect(authorize.get('code_challenge')).toBe(
      toBase64Url(
        createHash('sha256').update(params.get('code_verifier')!).digest()
      )
    );
    expect(result).toMatchObject({
      access: 'access-token',
      refresh: 'refresh-token',
      platformOrigin: PLATFORM_ORIGIN,
    });
    expect(result.expires).toBeGreaterThanOrEqual(start + 600_000);
    expect(result.expires).toBeLessThanOrEqual(Date.now() + 600_000);
  });

  it('refreshes with the issuing platform and returns the rotated refresh token', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json(tokenPayload));
    vi.stubGlobal('fetch', fetchMock);
    const result = await refreshParallelServiceKeys({
      platformOrigin: PLATFORM_ORIGIN,
      refresh: 'previous-refresh-token',
    });
    const [[url, request]] = fetchMock.mock.calls;
    expect(url).toBe(`${PLATFORM_ORIGIN}/getServiceKeys/token`);
    expect(Object.fromEntries(request?.body as URLSearchParams)).toEqual({
      grant_type: 'refresh_token',
      refresh_token: 'previous-refresh-token',
    });
    expect(result.refresh).toBe('refresh-token');
  });
  it('rejects when the callback state does not match', async () => {
    const fetchMock = stubTokenExchange();

    await expect(
      login(() => `?code=abc&state=not-the-real-state`)
    ).rejects.toThrow(/state check failed/i);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects when the callback returns an error', async () => {
    const fetchMock = stubTokenExchange();

    await expect(
      login((authUrl) => {
        const state = authUrl.searchParams.get('state') ?? '';
        return `?error=access_denied&error_description=nope&state=${encodeURIComponent(state)}`;
      })
    ).rejects.toThrow(/login failed: nope/i);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('finishes login without waiting for the callback client to disconnect', async () => {
    stubTokenExchange();
    let socket: Socket | undefined;

    const loginPromise = loginWithParallelServiceKeys({
      ...loginOptions,
      onAuthUrl: (rawUrl) => {
        const authUrl = new URL(rawUrl);
        const redirectUri = new URL(
          authUrl.searchParams.get('redirect_uri') ?? ''
        );
        const state = authUrl.searchParams.get('state') ?? '';
        socket = connect(Number(redirectUri.port), redirectUri.hostname, () => {
          socket?.write(
            `POST ${redirectUri.pathname}?code=abc&state=${encodeURIComponent(state)} HTTP/1.1\r\n` +
              `Host: ${redirectUri.host}\r\n` +
              'Transfer-Encoding: chunked\r\n' +
              'Connection: keep-alive\r\n\r\n' +
              '1\r\nx\r\n'
          );
        });
        socket.on('error', () => {});
        socket.resume();
      },
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      loginPromise.then((result) => ({ result })),
      new Promise<{ timedOut: true }>((resolve) => {
        timer = setTimeout(() => resolve({ timedOut: true }), 1_000);
      }),
    ]);

    clearTimeout(timer);
    socket?.destroy();
    await loginPromise;

    expect(outcome).toMatchObject({ result: { access: 'access-token' } });
  });

  it('handles a follow-up request while the callback listener is closing', async () => {
    let socket: Socket | undefined;
    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ client_id: 'pi-client' }))
        .mockImplementationOnce(async () => {
          setImmediate(() => {
            socket?.write(
              '0\r\n\r\n' +
                'GET /favicon.ico HTTP/1.1\r\n' +
                'Host: 127.0.0.1\r\n' +
                'Connection: close\r\n\r\n'
            );
          });
          return Response.json(tokenPayload);
        })
    );

    const result = await loginWithParallelServiceKeys({
      ...loginOptions,
      onAuthUrl: (rawUrl) => {
        const authUrl = new URL(rawUrl);
        const redirectUri = new URL(
          authUrl.searchParams.get('redirect_uri') ?? ''
        );
        const state = authUrl.searchParams.get('state') ?? '';
        socket = connect(Number(redirectUri.port), redirectUri.hostname, () => {
          socket?.write(
            `POST ${redirectUri.pathname}?code=abc&state=${encodeURIComponent(state)} HTTP/1.1\r\n` +
              `Host: ${redirectUri.host}\r\n` +
              'Transfer-Encoding: chunked\r\n' +
              'Connection: keep-alive\r\n\r\n' +
              '1\r\nx\r\n'
          );
        });
        socket.on('error', () => {});
        socket.resume();
        socket.setTimeout(1_000, () => socket?.destroy());
      },
    });

    expect(result.access).toBe('access-token');
  });
});

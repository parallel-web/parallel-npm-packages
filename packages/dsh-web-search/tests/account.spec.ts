import type { Context } from '@deepseek-ai/cordis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ACCOUNT,
  ACCOUNT_URL,
  CREDENTIAL_KEY,
  MCP_ENDPOINT,
  accountToken,
} from '../src/access.ts';
import { callMcp } from '../src/transport.ts';

function host(overrides: Record<string, unknown> = {}) {
  const payload = {
    type: 'mcp-oauth-grant',
    version: 1,
    id: 'test-grant',
    serverUrl: ACCOUNT_URL,
    issuer: 'https://platform.parallel.ai/getServiceKeys',
    resource: ACCOUNT_URL,
    tokens: { access_token: 'test-access' },
    expiresAt: Date.now() + 60000,
    ...overrides,
  };
  const readRecord = vi.fn(
    async (_key: string): Promise<unknown> => ({ kind: 'grant', payload })
  );
  const probe = vi.fn(async () => ({ ok: true }));
  const source = accountToken({
    get: (key: string) => (key === 'credentials' ? { readRecord } : { probe }),
  } as unknown as Context);
  return { source, readRecord, payload, probe };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Native web access with a managed account', () => {
  it('uses only this grant and returns to free requests immediately on sign-out', async () => {
    const { source, readRecord } = host();
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () =>
        Response.json({ id: 1, result: { structuredContent: { ok: true } } })
      );
    await callMcp('web_search', {}, 'session', undefined, source);
    readRecord.mockResolvedValueOnce(undefined);
    await callMcp('web_fetch', {}, 'session', undefined, source);
    expect(readRecord.mock.calls).toEqual([[CREDENTIAL_KEY], [CREDENTIAL_KEY]]);
    expect(request.mock.calls[0]?.[0]).toBe(ACCOUNT_URL);
    expect(request.mock.calls[0]?.[1]?.redirect).toBe('error');
    expect(
      new Headers(request.mock.calls[0]?.[1]?.headers).get('authorization')
    ).toBe('Bearer test-access');
    expect(request.mock.calls[1]?.[0]).toBe(MCP_ENDPOINT);
    expect(
      new Headers(request.mock.calls[1]?.[1]?.headers).has('authorization')
    ).toBe(false);
  });

  it.each([
    { serverUrl: MCP_ENDPOINT },
    { resource: 'https://example.test' },
    { issuer: 'https://example.test' },
    { version: 2 },
    { tokens: {} },
    { tokens: { access_token: 'test\r\nheader' } },
    { configuredScope: 'unexpected' },
    { configuredClientId: 'another-client' },
    { expiresAt: 'unknown' },
  ])('blocks an invalid grant %j before networking', async (override) => {
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(Error('unexpected call'));
    await expect(
      callMcp('web_fetch', {}, 'session', undefined, host(override).source)
    ).rejects.toThrow(/Reconnect/);
    expect(request).not.toHaveBeenCalled();
  });

  it('delegates refresh to Harness and checks the replacement grant', async () => {
    const { source, probe, payload } = host({ expiresAt: 0 });
    probe.mockImplementationOnce(async () => {
      payload.tokens.access_token = 'renewed';
      payload.expiresAt = Date.now() + 10000;
      return { ok: true };
    });
    const signal = new AbortController().signal;
    expect(await source(signal)).toBe('renewed');
    expect(probe).toHaveBeenCalledWith(ACCOUNT, { signal });
  });

  it('never dispatches the original request under a different account after refresh', async () => {
    const { source, probe, payload } = host({ expiresAt: 0 });
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(Error('unexpected request'));
    probe.mockImplementationOnce(async () => {
      payload.id = 'second-grant';
      payload.expiresAt = Date.now() + 60000;
      return { ok: true };
    });
    await expect(
      callMcp('web_fetch', {}, 'session', undefined, source)
    ).rejects.toThrow(/Reconnect/);
    expect(request).not.toHaveBeenCalled();
  });

  it('fails closed when refresh does not replace the expired grant', async () => {
    const { source } = host({ expiresAt: 0 });
    await expect(source()).rejects.toThrow(/Reconnect/);
  });

  it('does not fall back to the anonymous endpoint on authorization failure', async () => {
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 401 }));
    await expect(
      callMcp('web_search', {}, 'session', undefined, host().source)
    ).rejects.toMatchObject({ status: 401 });
    expect(request).toHaveBeenCalledTimes(1);
  });
});

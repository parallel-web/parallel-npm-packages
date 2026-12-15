import {
  ACCOUNT_URL,
  MCP_ENDPOINT,
  isRecord,
  type TokenSource,
} from './access.ts';
import { EventSourceParserStream } from 'eventsource-parser/stream';
import type { Parallel } from 'parallel-web';
import manifest from '../package.json' with { type: 'json' };

export const USER_AGENT =
  'parallel-dsh/' +
  manifest.version +
  ' (+https://github.com/parallel-web/parallel-npm-packages/tree/main/packages/dsh-web-search)';

export function requestOptions(signal?: AbortSignal): Parallel.RequestOptions {
  return {
    signal,
    timeout: 60_000,
    maxRetries: 0,
    headers: { 'User-Agent': USER_AGENT },
    fetchOptions: { redirect: 'error' },
  };
}

// The MCP endpoint sends Retry-After as a number of seconds. Only surface a
// validated delay. Never echo a response header or replay a request.
export function rateLimitMessage(error: unknown, action: 'search' | 'fetch') {
  if (!isRecord(error) || error.status !== 429) return;
  const delay = error.retryAfter;
  const hint =
    typeof delay === 'string' &&
    /^\d+$/.test(delay) &&
    Number.isSafeInteger(Number(delay))
      ? 'Retry after ' + Number(delay) + ' seconds.'
      : 'Try again later.';
  return 'Parallel ' + action + ' rate limit reached (429). ' + hint;
}

export async function callMcp(
  name: 'web_search' | 'web_fetch',
  args: Record<string, unknown>,
  sessionId: string,
  signal?: AbortSignal,
  tokenSource?: TokenSource
): Promise<unknown> {
  const token = await tokenSource?.(signal);
  // Signed schemas carry session attribution in the header only.
  const input = { ...args };
  if (token) delete input.session_id;
  const timeout = AbortSignal.timeout(60_000);
  const id = 1;
  const response = await fetch(token ? ACCOUNT_URL : MCP_ENDPOINT, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      'User-Agent': USER_AGENT,
      'x-parallel-session-id': sessionId,
    },
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name, arguments: input },
    }),
  });

  if (!response.ok) {
    await response.body?.cancel();
    throw Object.assign(new Error('Parallel MCP HTTP ' + response.status), {
      status: response.status,
      retryAfter: response.headers.get('retry-after'),
    });
  }
  const payload = await readMcpResponse(response, id);
  if (!isRecord(payload) || payload.id !== id)
    throw new TypeError('Invalid MCP response id');
  if (isRecord(payload.error)) {
    throw new Error(
      !token && typeof payload.error.message === 'string'
        ? payload.error.message
        : 'Parallel MCP returned an error'
    );
  }
  if (!isRecord(payload.result) || payload.result.isError === true) {
    throw new Error('Parallel MCP tool call failed');
  }
  return payload.result.structuredContent;
}

async function readMcpResponse(
  response: Response,
  requestId: number
): Promise<unknown> {
  const contentType = response.headers.get('content-type')?.split(';', 1)[0];
  if (contentType?.trim().toLowerCase() !== 'text/event-stream') {
    return response.json();
  }

  const events = response.body
    ?.pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream());
  if (events) {
    for await (const event of events) {
      if (!event.data) continue;
      const payload: unknown = JSON.parse(event.data);
      if (isRecord(payload) && payload.id === requestId) return payload;
    }
  }

  throw new Error('Parallel MCP stream ended before the tool reply');
}

import { isRecord, type TokenSource } from './access.ts';
import { lookup } from 'node:dns/promises';
import {
  WebError,
  type WebFetchProvider,
  type WebFetchRequest,
  type WebFetchResult,
} from '@deepseek-ai/dsh-web';
import ipaddr from 'ipaddr.js';
import Parallel from 'parallel-web';
import { PARALLEL_API_ORIGIN, PARALLEL_PROVIDER_ID } from './provider.ts';
import { callMcp, requestOptions } from './transport.ts';

// Leave room for the tool's own formatting and external content notice.
export const MAX_FETCH_CHARS = 100_000;

function blocked(): never {
  throw new WebError(
    'Parallel only reads public HTTP(S) URLs without credentials.',
    'WEB_BLOCKED_URL'
  );
}

export async function publicUrl(input: string): Promise<string> {
  if (!URL.canParse(input))
    throw new WebError('Invalid URL', 'WEB_INVALID_URL');
  const url = new URL(input);
  const host = url.hostname.replace(/^\[|\]$|\.$/g, '');
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    /(^|\.)(localhost|local|internal|lan|home|home\.arpa|onion)$/i.test(host) ||
    [...url.searchParams.keys()].some((key) =>
      /^(?:(?:access|id|auth|refresh)[_-]?)?token$|^(?:api[_-]?key|key|sig|signature|password|secret|authorization|x-amz-.+|x-goog-.+)$/i.test(
        key
      )
    )
  )
    blocked();
  url.hash = '';
  if (ipaddr.isValid(host)) {
    if (ipaddr.process(host).range() !== 'unicast') blocked();
  } else {
    if (!host.includes('.')) blocked();
    // Avoid disclosing intranet URLs that happen to have a public-looking name.
    const addresses = await lookup(host, { all: true }).catch(() => {
      throw new WebError(
        'Cannot resolve the public hostname.',
        'WEB_FETCH_DNS_FAILED'
      );
    });
    if (
      !addresses.length ||
      addresses.some(
        ({ address }) => ipaddr.process(address).range() !== 'unicast'
      )
    )
      blocked();
  }
  return url.href;
}

export function mapFetchResponse(
  payload: unknown,
  url: string
): WebFetchResult {
  if (
    !isRecord(payload) ||
    !Array.isArray(payload.results) ||
    payload.results.length !== 1 ||
    (payload.errors !== undefined &&
      (!Array.isArray(payload.errors) || payload.errors.length > 0))
  ) {
    throw new WebError(
      'Parallel could not retrieve this page.',
      'WEB_PROVIDER_ERROR'
    );
  }
  const page: unknown = payload.results[0];
  if (
    !isRecord(page) ||
    typeof page.full_content !== 'string' ||
    !page.full_content.trim()
  ) {
    throw new WebError(
      'Parallel returned no readable page content.',
      'WEB_PROVIDER_ERROR'
    );
  }
  // As in Harness's built-in remote Fetch API, this status describes a
  // successful retrieval. The upstream origin HTTP status is unavailable.
  return {
    url,
    statusCode: 200,
    body: {
      kind: 'text',
      content: page.full_content.slice(0, MAX_FETCH_CHARS),
    },
    truncated: page.full_content.length > MAX_FETCH_CHARS,
  };
}

export class ParallelFetchProvider implements WebFetchProvider {
  readonly id = PARALLEL_PROVIDER_ID;
  readonly title = 'Parallel';
  readonly description: { en: string; zh: string };
  private client?: Parallel;

  constructor(
    private readonly apiKey: string,
    private readonly sessionId: string,
    private readonly tokenSource?: TokenSource
  ) {
    this.description = apiKey
      ? {
          en: 'Send public page and PDF URLs to Parallel Extract with your API key. Charges apply.',
          zh: '使用您的 API 密钥将公开网页和 PDF 链接发送至 Parallel Extract，按用量计费。',
        }
      : {
          en: 'Send public page and PDF URLs to Parallel for text extraction. Free with limits when signed out. Connected account usage may be billed.',
          zh: '将公开网页和 PDF 链接发送至 Parallel，提取正文。未连接时免费且有额度限制，连接账号后可能产生费用。',
        };
  }

  available(): boolean {
    return true;
  }

  async fetch(
    request: WebFetchRequest,
    signal?: AbortSignal
  ): Promise<WebFetchResult> {
    try {
      signal?.throwIfAborted();
      const url = await publicUrl(request.url);
      signal?.throwIfAborted();
      let payload: unknown;
      if (this.apiKey) {
        this.client ??= new Parallel({
          apiKey: this.apiKey,
          baseURL: PARALLEL_API_ORIGIN,
        });
        payload = await this.client.extract(
          {
            urls: [url],
            session_id: this.sessionId,
            // Ask for one extra character so we can distinguish an exact fit.
            advanced_settings: {
              full_content: { max_chars_per_result: MAX_FETCH_CHARS + 1 },
            },
          },
          requestOptions(signal)
        );
      } else {
        payload = await callMcp(
          'web_fetch',
          { urls: [url], full_content: true },
          this.sessionId,
          signal,
          this.tokenSource
        );
      }
      return mapFetchResponse(payload, url);
    } catch (error) {
      if (signal?.aborted)
        throw new WebError('Parallel fetch aborted', 'WEB_ABORTED');
      if (error instanceof WebError) throw error;
      if (error instanceof Error && 'status' in error && error.status === 429)
        throw new WebError(
          'Parallel fetch rate limit reached (429). Try again later.',
          'WEB_PROVIDER_ERROR'
        );
      throw new WebError(
        'Parallel fetch request failed.',
        'WEB_PROVIDER_ERROR'
      );
    }
  }
}

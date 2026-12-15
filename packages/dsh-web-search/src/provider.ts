import { isRecord, type TokenSource } from './access.ts';
import { randomUUID } from 'node:crypto';
import { callMcp, requestOptions } from './transport.ts';
import Parallel, {
  APIUserAbortError,
  type Parallel as ParallelTypes,
} from 'parallel-web';
import { WebError } from '@deepseek-ai/dsh-web';
import type {
  WebSearchProvider,
  WebSearchRequest,
  WebSearchResult,
  WebSearchSource,
} from '@deepseek-ai/dsh-web';

export const PARALLEL_PROVIDER_ID = 'parallel';
export const PARALLEL_API_ORIGIN = 'https://api.parallel.ai';
export const DEFAULT_MAX_CHARS_TOTAL = 25_000;
export const PARALLEL_SEARCH_MODES = ['turbo', 'basic', 'advanced'] as const;

export type ParallelSearchMode = (typeof PARALLEL_SEARCH_MODES)[number];

export interface ParallelSearchProviderOptions {
  sessionId?: string;
  tokenSource?: TokenSource;
  apiKey: string;
  mode?: ParallelSearchMode;
  maxCharsTotal: number;
  maxCharsPerResult?: number;
}

export interface SearchClient {
  search(
    body: ParallelTypes.SearchParams,
    options: ParallelTypes.RequestOptions
  ): PromiseLike<unknown>;
}

export type SearchClientFactory = (apiKey: string) => SearchClient;

const createProductionClient: SearchClientFactory = (apiKey) =>
  new Parallel({
    apiKey,
    baseURL: PARALLEL_API_ORIGIN,
  });

/**
 * Parallel-backed search provider. The SDK client is created lazily so an
 * unavailable provider never constructs a credential-bearing client.
 */
export class ParallelSearchProvider implements WebSearchProvider {
  readonly id = PARALLEL_PROVIDER_ID;
  private client: SearchClient | undefined;
  private readonly sessionId: string;
  readonly title = 'Parallel';
  readonly description: { en: string; zh: string };

  constructor(
    private readonly options: ParallelSearchProviderOptions,
    private readonly createClient: SearchClientFactory = createProductionClient
  ) {
    this.sessionId = options.sessionId ?? randomUUID();
    this.description = options.apiKey
      ? {
          en: 'Send queries to Parallel Search using your API key. Charges apply.',
          zh: '使用您的 API 密钥将查询发送至 Parallel Search，按用量计费。',
        }
      : {
          en: 'Send queries to Parallel for web results with source links. Free with limits when signed out. Connected account usage may be billed.',
          zh: '将查询发送至 Parallel，搜索网页并返回来源链接。未连接时免费且有额度限制，连接账号后可能产生费用。',
        };
  }

  available(): boolean {
    return (
      isMode(this.options.mode) &&
      isPositiveInteger(this.options.maxCharsTotal) &&
      (this.options.maxCharsPerResult === undefined ||
        isPositiveInteger(this.options.maxCharsPerResult))
    );
  }

  async search(
    request: WebSearchRequest,
    signal?: AbortSignal
  ): Promise<WebSearchResult> {
    if (signal?.aborted) throw abortedError();

    let payload: unknown;
    try {
      payload =
        this.options.apiKey.length === 0
          ? await callMcp(
              'web_search',
              {
                objective: request.query,
                search_queries: [request.query],
                session_id: this.sessionId,
              },
              this.sessionId,
              signal,
              this.options.tokenSource
            )
          : await this.getClient().search(
              {
                ...buildSearchBody(request, this.options),
                session_id: this.sessionId,
              },
              requestOptions(signal)
            );
    } catch (error: unknown) {
      if (signal?.aborted || error instanceof APIUserAbortError)
        throw abortedError(error, this.options.apiKey);
      throw providerError(
        'Parallel search request failed',
        error,
        this.options.apiKey
      );
    }

    try {
      return mapParallelResponse(
        payload,
        this.options.apiKey.length === 0 ? this.options : undefined
      );
    } catch (error: unknown) {
      throw providerError(
        'Parallel returned an invalid search response',
        error,
        this.options.apiKey
      );
    }
  }

  private getClient(): SearchClient {
    return (this.client ??= this.createClient(this.options.apiKey));
  }
}

export function buildSearchBody(
  request: WebSearchRequest,
  options: Pick<
    ParallelSearchProviderOptions,
    'mode' | 'maxCharsTotal' | 'maxCharsPerResult'
  >
): ParallelTypes.SearchParams {
  const excerptSettings =
    options.maxCharsPerResult === undefined
      ? undefined
      : { max_chars_per_result: options.maxCharsPerResult };
  const advancedSettings =
    request.maxResults === undefined && excerptSettings === undefined
      ? undefined
      : {
          ...(request.maxResults === undefined
            ? {}
            : { max_results: request.maxResults }),
          ...(excerptSettings === undefined
            ? {}
            : { excerpt_settings: excerptSettings }),
        };

  return {
    objective: request.query,
    search_queries: [request.query],
    ...(options.mode === undefined ? {} : { mode: options.mode }),
    max_chars_total: options.maxCharsTotal,
    ...(advancedSettings === undefined
      ? {}
      : { advanced_settings: advancedSettings }),
  };
}

export function mapParallelResponse(
  payload: unknown,
  excerptLimits?: Pick<
    ParallelSearchProviderOptions,
    'maxCharsTotal' | 'maxCharsPerResult'
  >
): WebSearchResult {
  if (!isRecord(payload) || !Array.isArray(payload.results)) {
    throw new TypeError('response.results must be an array');
  }

  // MCP has no excerpt controls. Bound the normalized snippets locally,
  // including separators, while leaving source-count truncation to Harness.
  let remaining = excerptLimits?.maxCharsTotal ?? Infinity;
  return {
    sources: payload.results.map((value) => {
      const { snippet, ...source } = mapParallelResult(value);
      if (snippet === undefined) return source;
      const bounded = snippet.slice(
        0,
        Math.min(remaining, excerptLimits?.maxCharsPerResult ?? Infinity)
      );
      remaining -= bounded.length;
      return bounded.length === 0 ? source : { ...source, snippet: bounded };
    }),
    truncated: false,
  };
}

function mapParallelResult(value: unknown): WebSearchSource {
  if (!isRecord(value)) throw new TypeError('each result must be an object');
  if (typeof value.url !== 'string' || value.url.trim().length === 0) {
    throw new TypeError('result.url must be a nonblank string');
  }
  if (
    !Array.isArray(value.excerpts) ||
    !value.excerpts.every((excerpt) => typeof excerpt === 'string')
  ) {
    throw new TypeError('result.excerpts must be an array of strings');
  }

  const title = optionalNonblankString(value.title, 'result.title');
  const publishedAt = optionalNonblankString(
    value.publish_date,
    'result.publish_date'
  );
  const excerpts = value.excerpts.filter(
    (excerpt) => excerpt.trim().length > 0
  );

  return {
    url: value.url,
    ...(title === undefined ? {} : { title }),
    ...(excerpts.length === 0 ? {} : { snippet: excerpts.join('\n\n') }),
    ...(publishedAt === undefined ? {} : { publishedAt }),
  };
}

function optionalNonblankString(
  value: unknown,
  field: string
): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string')
    throw new TypeError(`${field} must be a string, null, or absent`);
  return value.trim().length === 0 ? undefined : value;
}

function isPositiveInteger(value: number): boolean {
  return Number.isInteger(value) && value > 0;
}

function isMode(value: unknown): value is ParallelSearchMode | undefined {
  return (
    value === undefined || PARALLEL_SEARCH_MODES.some((mode) => mode === value)
  );
}

function abortedError(cause?: unknown, apiKey = ''): WebError {
  return new WebError(
    'Parallel search aborted',
    'WEB_ABORTED',
    cause === undefined ? {} : { cause: safeDiagnostic(cause, apiKey) }
  );
}

function providerError(
  message: string,
  cause: unknown,
  apiKey: string
): WebError {
  if (cause instanceof Error && 'status' in cause && cause.status === 429) {
    message = 'Parallel search rate limit reached (429). Try again later.';
  }
  return new WebError(message, 'WEB_PROVIDER_ERROR', {
    cause: safeDiagnostic(cause, apiKey),
  });
}

/**
 * Preserve one useful diagnostic message without retaining an SDK error,
 * stack, nested cause, or credential-bearing transport metadata.
 */
function safeDiagnostic(error: unknown, apiKey: string): Error {
  let message: string;
  try {
    message = error instanceof Error ? error.message : String(error);
  } catch {
    message = 'Unrenderable provider failure';
  }

  if (apiKey.length > 0) message = message.replaceAll(apiKey, '[REDACTED]');
  return new Error(
    message.trim().length > 0 ? message : 'Unknown provider failure'
  );
}

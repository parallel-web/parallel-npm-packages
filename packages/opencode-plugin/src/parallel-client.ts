declare const __PACKAGE_VERSION__: string;

import Parallel from 'parallel-web';

export interface ParallelSearchInput {
  objective: string;
  search_queries: string[];
  mode?: Parallel.SearchParams['mode'];
  session_id?: string;
}

export interface ParallelExtractInput {
  urls: string[];
  objective?: string;
  search_queries?: string[];
  session_id?: string;
}

function createParallelClient(apiKey: string) {
  return new Parallel({
    apiKey,
    defaultHeaders: {
      'X-Tool-Calling-Package': `npm:@parallel-web/opencode-plugin/v${__PACKAGE_VERSION__ ?? '0.0.0'}`,
    },
  });
}

export async function runParallelSearch(
  apiKey: string,
  input: ParallelSearchInput,
  signal?: AbortSignal
) {
  const client = createParallelClient(apiKey);
  return await client.search(
    {
      objective: input.objective,
      search_queries: input.search_queries,
      mode: input.mode ?? 'fast',
      session_id: input.session_id,
    },
    { signal }
  );
}

export async function runParallelExtract(
  apiKey: string,
  input: ParallelExtractInput,
  signal?: AbortSignal
) {
  const client = createParallelClient(apiKey);
  // Rely on the default excerpt behavior: with an objective/search_queries the
  // excerpts are focused on the relevant content; without them Extract returns
  // whole-page markdown. We intentionally do NOT force `full_content` — enabling
  // it without an objective/search_queries makes excerpts redundant (and the API
  // warns about it). See https://docs.parallel.ai/extract/best-practices.
  return await client.extract(
    {
      urls: input.urls,
      session_id: input.session_id,
      objective: input.objective,
      search_queries: input.search_queries,
    },
    { signal }
  );
}

export function isParallelAuthenticationError(error: unknown) {
  if (!(error instanceof Error)) {
    return false;
  }

  const status =
    typeof error === 'object' && error !== null && 'status' in error
      ? (error as { status?: number }).status
      : undefined;

  return (
    status === 401 ||
    error.name === 'AuthenticationError' ||
    /unauthorized|authentication|api key/i.test(error.message)
  );
}

const AUTH_ERROR_MESSAGE =
  'Parallel authentication failed. ' +
  'Re-run `opencode auth login parallel`, or set a valid PARALLEL_API_KEY.';

/**
 * Normalizes errors from the Parallel SDK for surfacing to the agent. Auth
 * failures become an actionable message.
 */
export function toParallelToolError(error: unknown): Error {
  if (isParallelAuthenticationError(error)) {
    return new Error(AUTH_ERROR_MESSAGE);
  }
  return error instanceof Error ? error : new Error(String(error));
}

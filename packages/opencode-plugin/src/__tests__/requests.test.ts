import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createParallelFetchTool } from '../tools/parallel-fetch.js';
import { createParallelSearchTool } from '../tools/parallel-search.js';

const getKey = async () => 'fixture-key';
const search = createParallelSearchTool(getKey);
const fetchPage = createParallelFetchTool(getKey);
const query = {
  objective: 'Find the latest release notes',
  search_queries: ['example release notes', 'example changelog'],
};

describe('Search and Fetch requests', () => {
  const requests: Array<{ path: string; body: unknown }> = [];

  beforeEach(() => {
    vi.stubEnv('PARALLEL_BASE_URL', 'https://api.example.test');
    vi.stubGlobal('__PACKAGE_VERSION__', 'test');
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      requests.push({
        path: new URL(url).pathname,
        body: JSON.parse(String(init.body)),
      });
      return Response.json({
        session_id: 'session_example',
        results: [{ url: 'https://example.test/release', excerpts: ['v2'] }],
      });
    });
  });

  afterEach(() => {
    requests.length = 0;
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('starts in fast mode and reuses a search session for the selected page', async () => {
    const result = await search.execute(search.input.parse(query));
    const { session_id, results } = JSON.parse(result.content);
    const urls = [results[0].url];
    await fetchPage.execute(
      fetchPage.input.parse({ ...query, urls, session_id })
    );
    expect(requests).toEqual([
      { path: '/v1/search', body: { ...query, mode: 'fast' } },
      { path: '/v1/extract', body: { ...query, urls, session_id } },
    ]);
  });

  it.each(['turbo', 'fast', 'basic', 'advanced'])(
    'passes %s and a prior session to Search',
    async (mode) => {
      const input = { ...query, mode, session_id: 'session_prior' };
      await search.execute(search.input.parse(input));
      expect(requests[0].body).toEqual(input);
    }
  );

  it('accepts an independent Fetch without inheriting a previous session', async () => {
    await search.execute({ ...query, session_id: 'session_prior' });
    const urls = ['https://example.test/other'];
    await fetchPage.execute({ urls });
    expect(requests[1].body).toEqual({ urls });
  });
});

import { afterEach, expect, it, vi } from 'vitest';
import { createSearchTool, searchTool } from '../index.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('sends the requested and configured modes to v1 Search', async () => {
  vi.stubEnv('PARALLEL_API_KEY', 'test-key');
  vi.stubEnv('PARALLEL_BASE_URL', '');
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({
      search_id: 'search_test',
      session_id: 'session_test',
      results: [],
    })
  );
  const input = { search_queries: ['Parallel Search modes'] };
  const options = { toolCallId: 'test', messages: [] };

  await searchTool.execute!({ ...input, mode: 'turbo' }, options);
  await createSearchTool({ mode: 'fast' }).execute!(input, options);

  expect(
    fetch.mock.calls.map(([url, init]) => [
      url,
      JSON.parse(init?.body as string),
    ])
  ).toEqual([
    ['https://api.parallel.ai/v1/search', { ...input, mode: 'turbo' }],
    ['https://api.parallel.ai/v1/search', { ...input, mode: 'fast' }],
  ]);
});

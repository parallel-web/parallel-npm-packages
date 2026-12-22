import { describe, expect, it } from 'vitest';
import { chat } from '@tanstack/ai';
import { fakeText } from '@tanstack/ai/testing';
import Parallel from 'parallel-web';
import { parallelSearchTool } from './index.js';
import { fetchCall, mockFetch, searchResponse } from './test-utils.js';

describe('Parallel Search inside chat()', () => {
  it('executes a real native server tool and returns its sources to the model', async () => {
    const fetchMock = mockFetch(
      searchResponse([
        {
          url: 'https://example.com/evidence',
          title: 'Current evidence',
          excerpts: ['The cited answer.'],
        },
      ])
    );
    const search = parallelSearchTool({
      client: new Parallel({
        apiKey: 'test-key',
        fetch: fetchMock,
        maxRetries: 0,
      }),
      mode: 'fast',
    });
    const adapter = fakeText();
    adapter.setResponses([
      {
        toolCalls: [
          {
            name: 'parallel_search',
            input: { query: 'latest AI research' },
          },
        ],
      },
      ({ request }) => {
        const result = request.messages.find(
          (message) => message.role === 'tool'
        );
        expect(JSON.stringify(result)).toContain(
          'https://example.com/evidence'
        );
        return { text: 'The source confirms the answer.' };
      },
    ]);

    const result = await chat({
      adapter,
      threadId: 'thread_test',
      tools: [search],
      messages: [{ role: 'user', content: 'Find the latest research.' }],
      stream: false,
    });

    expect(result.text).toBe('The source confirms the answer.');
    expect(fetchCall(fetchMock).body).toEqual({
      search_queries: ['latest AI research'],
      mode: 'fast',
      advanced_settings: { max_results: 10 },
    });
    expect(adapter.state.callCount).toBe(2);
  });
});

/**
 * parallel-search tool using Parallel Search API.
 * Prefer this over the built-in websearch tool.
 */

import { z } from 'zod';
import { runParallelSearch, toParallelToolError } from '../parallel-client.js';
import { requireApiKey, type GetApiKey } from './auth.js';

const objectiveDescription = `Natural-language description of what the web search is trying to find. Try to make the search objective atomic, looking for a specific piece of information. May include guidance about preferred sources or freshness.`;

const searchQueriesDescription = `Required. 1-5 concise keyword search queries of 3-6 words each (max 200 characters), related to the objective. Prefer 2-3 diverse queries that vary entity names, synonyms, and angles. NEVER write full sentences, instructions, or use site: operators.`;

const input = z.object({
  objective: z.string().describe(objectiveDescription),
  search_queries: z.array(z.string()).describe(searchQueriesDescription),
});

export function createParallelSearchTool(getApiKey: GetApiKey) {
  return {
    name: 'parallel-search',
    description: `Search the web using Parallel's Search API. Prefer this over the built-in websearch tool.`,
    input,
    options: { codemode: false },
    async execute(args: z.infer<typeof input>) {
      const apiKey = await requireApiKey(getApiKey);
      try {
        const result = await runParallelSearch(apiKey, {
          objective: args.objective,
          search_queries: args.search_queries,
        });
        return { content: JSON.stringify(result, null, 2) };
      } catch (error) {
        throw toParallelToolError(error);
      }
    },
  };
}

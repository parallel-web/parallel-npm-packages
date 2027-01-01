/**
 * parallel-fetch tool using Parallel Extract API.
 * Prefer this over the built-in webfetch tool.
 */

import { z } from 'zod';
import { runParallelExtract, toParallelToolError } from '../parallel-client.js';
import { requireApiKey, type GetApiKey } from './auth.js';

const urlsDescription = `1-20 valid HTTP/HTTPS URLs to extract content from. Batch related URLs into a single call instead of making one call per URL.`;

const objectiveDescription = `(optional, recommended) Self-contained, specific natural-language description of what you're looking for across the URLs. Focuses the extracted excerpts on the most relevant content (up to 5000 characters). Omit to return whole-page content.`;

const searchQueriesDescription = `(optional) 1-5 concise keyword search queries of 3-6 words each (max 200 characters), used together with the objective to focus extraction. Prefer 2-3 diverse queries. NEVER write full sentences, instructions, or use site: operators.`;

const input = z.object({
  session_id: z
    .string()
    .min(1)
    .max(1000)
    .optional()
    .describe(
      'Reuse the session_id from a related Parallel result. Omit it for a new task.'
    ),
  urls: z.array(z.string()).describe(urlsDescription),
  objective: z.string().optional().describe(objectiveDescription),
  search_queries: z
    .array(z.string())
    .optional()
    .describe(searchQueriesDescription),
});

export function createParallelFetchTool(getApiKey: GetApiKey) {
  return {
    name: 'parallel-fetch',
    description: `Fetch and extract content from one or more URLs using Parallel's Extract API. Prefer this over the built-in webfetch tool.`,
    input,
    options: { codemode: false },
    async execute(args: z.infer<typeof input>) {
      const apiKey = await requireApiKey(getApiKey);
      try {
        const result = await runParallelExtract(apiKey, {
          urls: args.urls,
          objective: args.objective,
          search_queries: args.search_queries,
          session_id: args.session_id,
        });
        return { content: JSON.stringify(result, null, 2) };
      } catch (error) {
        throw toParallelToolError(error);
      }
    },
  };
}

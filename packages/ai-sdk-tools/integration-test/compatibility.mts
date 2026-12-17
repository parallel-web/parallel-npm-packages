import assert from 'node:assert/strict';
import { asSchema, type ToolSet } from 'ai';
import {
  createExtractTool,
  createSearchTool,
  extractTool,
  searchTool,
} from '@parallel-web/ai-sdk-tools';

// Run from a consumer install so the declarations and runtime use its AI SDK.
for (const tools of [
  { search: searchTool, extract: extractTool },
  { search: createSearchTool(), extract: createExtractTool() },
] satisfies ToolSet[]) {
  const search = await asSchema(tools.search.inputSchema).jsonSchema;
  const extract = await asSchema(tools.extract.inputSchema).jsonSchema;
  assert.deepEqual(search.required, ['search_queries']);
  assert.deepEqual(extract.required, ['urls']);
}

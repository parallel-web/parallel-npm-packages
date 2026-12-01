export type GetApiKey = () => Promise<string | undefined>;

export async function requireApiKey(getApiKey: GetApiKey) {
  const apiKey = await getApiKey();
  if (!apiKey) {
    throw new Error(
      'Parallel authentication required. Set PARALLEL_API_KEY or run `opencode auth login parallel`.'
    );
  }
  return apiKey;
}

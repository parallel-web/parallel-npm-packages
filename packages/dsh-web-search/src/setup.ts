import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-commands';
import type {} from '@deepseek-ai/dsh-settings';
import { isRecord } from './access.ts';

export function registerSetup(ctx: Context, keyed: boolean): void {
  const access = keyed
    ? 'Native calls use your Parallel API key. Charges apply.'
    : 'Free when signed out. Connected Parallel accounts may be billed.';
  ctx.commands.register({
    name: 'parallel-setup',
    description: 'Choose Parallel for web search, fetch or both. ' + access,
    input: { hint: 'both | search | fetch | status' },
    handler: async ({ rawInput, signal }) => {
      const choice = rawInput.trim().toLowerCase() || 'status';
      const current = () =>
        ctx.settings
          .describe({ redactSecrets: true })
          .find((d) => d.ns === 'web');
      const web = current();
      if (!web)
        return {
          kind: 'error',
          text: 'Open Plugins → Web search and fetch to choose providers.',
        };
      if (choice === 'status') {
        const value = isRecord(web.value) ? web.value : {};
        return {
          kind: 'success',
          text:
            'Search: ' +
            (value.searchProvider ?? 'automatic') +
            '. Fetch: ' +
            (value.fetchProvider ?? 'automatic') +
            '. ' +
            access +
            ' Use /parallel-setup both, search or fetch to change the profile.',
        };
      }
      if (!['both', 'search', 'fetch'].includes(choice)) {
        return {
          kind: 'error',
          text: 'Use /parallel-setup both, search, fetch or status.',
        };
      }
      const patch = {
        ...(choice !== 'fetch' ? { searchProvider: 'parallel' } : {}),
        ...(choice !== 'search' ? { fetchProvider: 'parallel' } : {}),
      };
      signal.throwIfAborted();
      try {
        await ctx.settings.update('web', patch, web.revision);
        const saved = current()?.value;
        if (
          isRecord(saved) &&
          Object.keys(patch).every((k) => saved[k] === 'parallel')
        ) {
          return {
            kind: 'success',
            text:
              'Parallel selected for ' +
              (choice === 'both' ? 'search and fetch' : choice) +
              '. ' +
              access +
              ' Change providers in Plugins → Web search and fetch.',
          };
        }
      } catch {
        signal.throwIfAborted();
        return {
          kind: 'error',
          text: 'Could not save the providers. Check Plugins → Web search and fetch.',
        };
      }
      return {
        kind: 'error',
        text: 'Could not verify the new providers. Check Plugins → Web search and fetch.',
      };
    },
  });
}

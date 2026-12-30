import { evaluatePluginCompatibility } from '@deepseek-ai/dsh-app-boot';
import { satisfies } from 'semver';
import { expect, test } from 'vitest';
import manifest from '../package.json';

test.each([
  ['0.3.0-rc.1', false],
  ['0.3.0-rc.2', true],
  ['0.3.0-rc.3', true],
  ['0.3.0-rc.4', true],
  ['0.3.0', true],
  ['0.3.1-alpha.1', false],
  ['0.3.1-rc.1', false],
  ['0.3.1', false],
  ['0.4.0-rc.1', false],
  ['0.4.0-rc.2', true],
  ['0.4.0', true],
  ['0.4.1-alpha.1', false],
  ['0.4.1', false],
] as const)('Harness and SDK peers agree on %s', (version, accepted) => {
  const issue = evaluatePluginCompatibility(manifest, {}, version);
  expect(issue === undefined).toBe(accepted);

  // Harness checks engines.dsh alone. Package managers check each peer.
  for (const [name, range] of Object.entries(manifest.peerDependencies)) {
    if (name.startsWith('@deepseek-ai/dsh-')) {
      expect(satisfies(version, range), name).toBe(accepted);
    }
  }
});

test.each([
  ['4.1.9', false],
  ['4.2.0', true],
  ['4.2.1', true],
  ['4.2.2', true],
  ['4.3.0', true],
  ['4.3.1', true],
  ['4.4.0', false],
] as const)('Cordis peer accepts 4.2.x and 4.3.x (%s)', (version, accepted) => {
  expect(
    satisfies(version, manifest.peerDependencies['@deepseek-ai/cordis'])
  ).toBe(accepted);
});

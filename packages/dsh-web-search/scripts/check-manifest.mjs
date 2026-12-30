import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { minVersion } from 'semver';
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include';

const manifest = JSON.parse(
  await readFile(new URL('../package.json', import.meta.url), 'utf8')
);
const rootManifest = JSON.parse(
  await readFile(new URL('../../../package.json', import.meta.url), 'utf8')
);

assert.equal(manifest.name, '@parallel-web/dsh-web-search');
assert.match(manifest.version, /^\d+\.\d+\.\d+(?:-rc\.\d+)?$/);
assert.equal(manifest.author, 'Parallel Web');
assert.equal(manifest.type, 'module');
assert.equal(manifest.license, 'MIT');
assert.deepEqual(manifest.repository, {
  type: 'git',
  url: 'git+https://github.com/parallel-web/parallel-npm-packages.git',
  directory: 'packages/dsh-web-search',
});
assert.equal(manifest.packageManager, undefined);
assert.equal(rootManifest.packageManager, 'pnpm@11.21.0');
assert.equal(manifest.engines.node, '^24.22.3 || >=26.13.1');
assert.equal(manifest.dsh?.bundle?.patch, './cordis.patch.yml');
assert.deepEqual(manifest.dependencies, {
  '@deepseek-ai/schemastery': '3.20.0',
  'eventsource-parser': '3.1.0',
  'ipaddr.js': '2.3.0',
  'parallel-web': '1.3.0',
});
const supportedHarness = '>=0.3.0-rc.2 <0.3.1-0 || >=0.4.0-rc.2 <0.4.1-0';
assert.equal(manifest.engines.dsh, supportedHarness);
assert.deepEqual(manifest.peerDependencies, {
  '@deepseek-ai/cordis': '~4.2.0 || ~4.3.0',
  '@deepseek-ai/dsh-launch-environment': supportedHarness,
  '@deepseek-ai/dsh-skill': supportedHarness,
  '@deepseek-ai/dsh-web': supportedHarness,
});
// Compile against the oldest supported host. CI loads the same tarball on newer hosts.
for (const [name, range] of Object.entries(manifest.peerDependencies)) {
  assert.equal(manifest.devDependencies[name], minVersion(range).version, name);
}
assert.equal(manifest.devDependencies['@deepseek-ai/dsh'], '0.3.0-rc.2');
assert.equal(manifest.devDependencies['@deepseek-ai/dsh-llm'], '0.3.0-rc.2');
assert.equal(
  manifest.devDependencies['@deepseek-ai/cordis-plugin-include'],
  '1.2.0'
);
assert.equal(
  manifest.devDependencies['@deepseek-ai/dsh-invariants'],
  undefined
);
assert.equal(manifest.exports['./invariant'], undefined);
assert.deepEqual(manifest.files, [
  'client.js',
  'lib/index.js',
  'lib/index.d.ts',
  'cordis.patch.yml',
  'icon.png',
  'locale/*.json',
  'docs/*.md',
  'README.md',
  'CONTRIBUTING.md',
  'SECURITY.md',
  'LICENSE',
]);

const patchText = await readFile(
  new URL('../cordis.patch.yml', import.meta.url),
  'utf8'
);
const patch = parseEntryYaml(patchText);
assert.deepEqual(patch, [
  {
    insert: [
      {
        id: 'web-search-parallel',
        name: '@parallel-web/dsh-web-search',
      },
    ],
  },
]);

const built = await import(
  new URL(`../lib/index.js?check=${Date.now()}`, import.meta.url)
);
assert.equal(
  'default' in built,
  false,
  'the Cordis namespace plugin must not have a default export'
);
for (const lang of ['en', 'zh']) {
  const { meta } = JSON.parse(
    await readFile(
      new URL('../locale/' + lang + '.json', import.meta.url),
      'utf8'
    )
  );
  assert.match(meta.title, /Parallel/);
  assert.ok(meta.description);
  assert.ok(
    (
      await readFile(new URL('../' + meta.detail, import.meta.url), 'utf8')
    ).includes('Parallel')
  );
}
assert.equal(built.PARALLEL_PROVIDER_ID, 'parallel');
assert.equal(
  built.Config.dict.apiKey.meta.role,
  'secret',
  'the packaged API key schema must retain secret redaction metadata'
);

process.stdout.write('manifest, patch, and public export surface are valid\n');

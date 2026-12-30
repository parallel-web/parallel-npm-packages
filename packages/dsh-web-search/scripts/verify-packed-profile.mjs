import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { satisfies } from 'semver';

function argument(name) {
  const index = process.argv.indexOf(name);
  assert.notEqual(index, -1, `missing ${name}`);
  return process.argv[index + 1];
}

const dshHome = resolve(argument('--dsh-home'));
const expectedVersion = argument('--expected-version');
const profileManifest = join(dshHome, 'profiles', 'web', 'package.json');
const profileRequire = createRequire(profileManifest);
const pluginManifest = profileRequire.resolve(
  '@parallel-web/dsh-web-search/package.json'
);
const pluginPackage = profileRequire(pluginManifest);
assert.equal(pluginPackage.version, expectedVersion);

// Resolve against the host that installed this profile, even outside the workspace.
const host = process.argv.includes('--host-dir')
  ? createRequire(resolve(argument('--host-dir'), 'package.json'))
  : createRequire(import.meta.url);
const installAnchor = host.resolve('@deepseek-ai/dsh/package.json');
const runtime = createRequire(installAnchor);
const { PluginPackages, createRuntimeResolution, loadProfileDirectory } =
  await import(runtime.resolve('@deepseek-ai/dsh-app-boot'));
const { Context } = await import(runtime.resolve('@deepseek-ai/cordis'));
const profile = loadProfileDirectory(
  'dsh',
  join(dshHome, 'profiles', 'web'),
  installAnchor
);
const resolution = await createRuntimeResolution({
  installAnchor,
  profile,
  home: dshHome,
});
const ctx = new Context();
await ctx.plugin(PluginPackages, { resolution });
const plugin = await import(
  pathToFileURL(profileRequire.resolve(pluginPackage.name)).href
);
// The base bundle owns the web service. Resolving it from the CLI can pick
// up a hoisted service from a different version of Harness in this workspace.
const base = createRequire(
  runtime.resolve('@deepseek-ai/dsh-base/package.json')
);
// pnpm cannot see peers supplied by Harness until the launcher loads them.
for (const [name, range] of Object.entries(pluginPackage.peerDependencies)) {
  const owner = name === '@deepseek-ai/dsh-web' ? base : runtime;
  const { version } = owner(name + '/package.json');
  assert.ok(
    satisfies(version, range),
    name + '@' + version + ' requires ' + range
  );
}
const { default: web } = await import(base.resolve('@deepseek-ai/dsh-web'));
const { default: skills } = await import(
  base.resolve('@deepseek-ai/dsh-skill')
);
await ctx.plugin(web, {
  searchProvider: 'parallel',
  fetchProvider: 'parallel',
});
await ctx.plugin(skills);
const fiber = await ctx.plugin(plugin, { apiKey: '' });
assert.equal(ctx.web.listProviders().search[0]?.title, 'Parallel');
assert.equal(ctx.web.listProviders().fetch[0]?.title, 'Parallel');
assert.deepEqual((await ctx.skills.list()).map((s) => s.name).sort(), [
  'parallel-check-docs',
  'parallel-verify-claims',
]);
const signal = AbortSignal.abort();
await assert.rejects(ctx.web.search({ query: 'packed profile' }, signal), {
  code: 'WEB_ABORTED',
});
await assert.rejects(ctx.web.fetch({ url: 'https://example.test' }, signal), {
  code: 'WEB_ABORTED',
});
await fiber.dispose();
assert.deepEqual(ctx.web.listProviders(), { search: [], fetch: [] });
assert.deepEqual(await ctx.skills.list(), []);
// Exercise the optional Web/Desktop path too. Observe registrations without
// starting network clients or touching the caller's real account.
const servers = new Map();
ctx.provide('tools', {});
ctx.provide('mcpManager', {
  register(name, entry) {
    assert.ok(!servers.has(name));
    servers.set(name, entry);
    return () => servers.delete(name);
  },
  list: () => [
    {
      name: 'parallel_account',
      status: { state: 'waiting-authorization', reason: 'missing' },
    },
  ],
});
const managed = await ctx.plugin(plugin, { apiKey: '' });
assert.equal(
  servers.get('parallel_account')?.oauth.credentialKey,
  'mcp-client/parallel-dsh'
);
assert.equal(servers.get('parallel_free')?.toolLoading, 'on-demand');
assert.deepEqual((await ctx.skills.list()).map((s) => s.name).sort(), [
  'parallel-check-docs',
  'parallel-monitor',
  'parallel-research',
  'parallel-verify-claims',
]);
await managed.dispose();
assert.deepEqual(await ctx.skills.list(), []);
await ctx.fiber.dispose();
process.stdout.write(
  'Packed profile registered both providers, managed servers and four skills.\n'
);

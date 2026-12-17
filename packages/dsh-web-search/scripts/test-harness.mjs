// Opt-in, live test. Run the actual CLI in a temporary profile, with its native
// tools routed to the packed plugin. Never print credentials or raw transcripts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const {
  values: { tarball, keyed },
} = parseArgs({
  options: {
    tarball: { type: 'string' },
    keyed: { type: 'boolean', default: false },
  },
});
assert.ok(tarball, 'Supply --tarball <absolute path to local .tgz>');
assert.ok(
  process.env.DEEPSEEK_API_KEY,
  'Set DEEPSEEK_API_KEY for the live model'
);
if (keyed)
  assert.ok(
    process.env.PARALLEL_API_KEY,
    'Set PARALLEL_API_KEY for authenticated testing'
  );

const cli = createRequire(import.meta.url).resolve(
  '@deepseek-ai/dsh/lib/bin.js'
);
const home = mkdtempSync(join(tmpdir(), 'parallel-harness-'));
const cwd = join(home, 'workspace');
const profile = join(home, 'profiles', 'headless');
const env = { DSH_HOME: home, DSH_TELEMETRY_MODE: 'DISABLED' };
for (const name of [
  'HOME',
  'USER',
  'PATH',
  'SHELL',
  'LANG',
  'TMPDIR',
  'SystemRoot',
]) {
  if (process.env[name]) env[name] = process.env[name];
}

function dsh(args, credentials = {}) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    env: { ...env, ...credentials },
    encoding: 'utf8',
    timeout: 150000,
    maxBuffer: 8 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error || result.status !== 0) {
    throw new Error(
      'Harness ' +
        args[0] +
        ' failed (' +
        (result.error?.code ?? result.status) +
        '). Check the runtime, keys and access.'
    );
  }
  return result.stdout;
}

try {
  mkdirSync(cwd);
  dsh(['plugin', '--profile', 'headless', 'add', resolve(tarball)]);
  writeFileSync(
    join(profile, 'cordis.patch.yml'),
    `- id: web
  name: '@deepseek-ai/dsh-web'
  config:
    searchProvider: parallel
    fetchProvider: parallel
- id: session-log-deepseek
  config:
    enabled: false
- id: tool-bash
  disabled: true
- id: tool-pwsh
  disabled: true
${keyed ? '' : "- id: web-search-parallel\n  config:\n    apiKey: ''\n"}`
  );
  const config = dsh(['--profile', 'headless', '--dump-config']);
  for (const setting of [
    'id: web-search-parallel',
    'searchProvider: parallel',
    'fetchProvider: parallel',
  ])
    assert.ok(config.includes(setting), 'Unconfigured setting ' + setting);

  if (!keyed) assert.match(config, /apiKey: (?:''|"")/);
  const events = dsh(
    [
      'headless',
      '--json',
      '--approval-policy',
      'never',
      'Use web_search once with one query for the official DeepSeek Harness GitHub repo. Use web_fetch once on https://orimi.com/pdf-test.pdf. Return the repository URL and quote the first sentence of the PDF, citing its URL. Use no other tools. If either call fails, stop and report it.',
    ],
    {
      DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
      ...(keyed ? { PARALLEL_API_KEY: process.env.PARALLEL_API_KEY } : {}),
    }
  )
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const final = events.find((e) => e.type === 'final');
  assert.ok(
    final?.reason?.kind === 'completed',
    'Harness did not complete the turn'
  );
  const calls = events.filter((e) => e.type === 'tool_call');
  assert.deepEqual(
    calls.map((e) => e.tool).sort(),
    ['web_fetch', 'web_search'],
    'Expected one search and one fetch'
  );
  for (const [tool, pattern] of [
    ['web_search', /github\.com\/deepseek-ai\/deepseek-harness/i],
    ['web_fetch', /Congratulations, your computer is equipped/i],
  ]) {
    const call = calls.find((e) => e.tool === tool);
    const output = events.find(
      (e) => e.type === 'tool_result' && call.callId === e.callId
    );
    if (
      output?.status === 'error' &&
      /rate limit reached \(429\)/.test(output.result)
    ) {
      const delay = /Retry after (\d+) seconds/.exec(output.result)?.[1];
      throw new Error(
        tool +
          ' was rate limited (429). ' +
          (delay ? 'Retry after ' + delay + ' seconds.' : 'Try again later.')
      );
    }
    assert.ok(
      output?.status === 'completed' && pattern.test(output.result),
      tool + ' did not return the required source'
    );
    assert.ok(pattern.test(final.text), 'Answer missing evidence from ' + tool);
  }
  assert.ok(
    final.text.includes('orimi.com/pdf-test.pdf'),
    'Answer missing PDF link'
  );
  console.log(
    'Harness returned both sources and quoted the PDF (' +
      (keyed ? 'authenticated' : 'anonymous') +
      ').'
  );
} finally {
  rmSync(home, { recursive: true, force: true });
}

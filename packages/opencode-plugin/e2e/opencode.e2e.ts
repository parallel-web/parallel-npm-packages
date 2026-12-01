/**
 * Live e2e: loads this package into a real OpenCode v2 CLI, logs in through
 * Parallel OAuth, and runs one Search and one Extract call. See
 * .agents/skills/e2e-opencode/SKILL.md for how to run it.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const packageDir = resolve(import.meta.dirname, '..');
const opencode = process.env.OPENCODE_BIN || 'opencode';
const model = process.env.OPENCODE_E2E_MODEL || 'openai/gpt-5.4-mini';
// `oauth` (default) logs in through the browser; `api-key` uses PARALLEL_API_KEY.
const authMode = process.env.OPENCODE_E2E_AUTH || 'oauth';
const platformLoginDir =
  process.env.PLATFORM_LOGIN_DIR || join(homedir(), 'repos', 'code');

const root = mkdtempSync(join(tmpdir(), 'opencode-e2e-'));
const project = join(root, 'project');
mkdirSync(project);
writeFileSync(
  join(project, 'opencode.json'),
  JSON.stringify({ plugins: [packageDir] })
);

const env: NodeJS.ProcessEnv = {
  ...process.env,
  HOME: join(root, 'home'),
  XDG_CONFIG_HOME: join(root, 'home', '.config'),
  XDG_DATA_HOME: join(root, 'home', '.local', 'share'),
  XDG_STATE_HOME: join(root, 'home', '.local', 'state'),
  XDG_CACHE_HOME: join(root, 'home', '.cache'),
};
// OAuth mode proves the stored login works, so the key must not leak in.
if (authMode === 'oauth') delete env.PARALLEL_API_KEY;

function run(args: string[], timeout = 300_000) {
  const result = spawnSync(opencode, ['--standalone', ...args], {
    cwd: project,
    env,
    encoding: 'utf8',
    timeout,
  });
  if (result.error) throw result.error;
  return result;
}

async function login() {
  const child = spawn(
    opencode,
    [
      'auth',
      'login',
      'parallel',
      '--method',
      'parallel-browser',
      '--standalone',
    ],
    { cwd: project, env }
  );
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  const exited = new Promise<number | null>((done) =>
    child.on('exit', (code) => done(code))
  );

  const url = await new Promise<string>((done, fail) => {
    const timer = setInterval(() => {
      const match = output.match(/https:\/\/\S+\/getServiceKeys\/authorize\S+/);
      if (match) {
        clearInterval(timer);
        done(match[0]);
      }
    }, 200);
    exited.then((code) => {
      clearInterval(timer);
      fail(new Error(`auth login exited (${code}) before the URL:\n${output}`));
    });
  });

  if (process.env.OPENCODE_E2E_MANUAL_LOGIN) {
    console.log(`Open this URL and approve the login:\n${url}`);
  } else {
    await approveWithMagicLink(url);
  }

  expect(await exited).toBe(0);
  expect(output).toContain('Connected to Parallel');
}

// Signs in the dedicated test account with platform_login.py (shapleyai/code),
// then delivers the captured callback to OpenCode's loopback listener.
async function approveWithMagicLink(url: string) {
  const result = spawnSync(
    'uv',
    [
      'run',
      '--quiet',
      'shapley/ui/scripts/platform_login.py',
      'authorize',
      '--url',
      url,
      '--include-pkce-result',
    ],
    { cwd: platformLoginDir, encoding: 'utf8', timeout: 240_000 }
  );
  if (result.error) throw result.error;
  const approval = JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '{}');
  expect(approval, result.stderr).toMatchObject({ ok: true });
  const callback = await fetch(approval.redirect_url);
  expect(callback.ok).toBe(true);
}

type ToolEvent = {
  type: string;
  part: {
    tool?: string;
    state?: { status?: string; output?: string; error?: unknown };
  };
};

describe('OpenCode v2 live e2e', () => {
  it('runs on OpenCode v2', () => {
    const version = run(['--version']).stdout.trim();
    expect(version).toMatch(/\bv?2\.\d+/);
  });

  it(`authenticates (${authMode})`, async () => {
    if (authMode === 'api-key') {
      expect(env.PARALLEL_API_KEY, 'PARALLEL_API_KEY').toBeTruthy();
      return;
    }
    await login();
    expect(run(['auth', 'list']).stdout).toMatch(/Parallel.*stored/);
  });

  it('calls parallel-search and parallel-fetch through the model', () => {
    const result = run([
      'run',
      '--archived',
      '--auto',
      '--format',
      'json',
      '-m',
      model,
      "Call the parallel-search tool once with objective 'Parallel Web Systems company' and search_queries ['Parallel Web Systems']. Then call parallel-fetch once with urls ['https://parallel.ai']. Then reply DONE.",
    ]);
    const events = result.stdout
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line) as ToolEvent);
    const tool = (name: string) => {
      const event = events.find(
        (item) => item.type === 'tool_use' && item.part.tool === name
      );
      expect(
        event,
        `${name} call\n${result.stdout}\n${result.stderr}`
      ).toBeDefined();
      expect(event!.part.state?.status, JSON.stringify(event!.part.state)).toBe(
        'completed'
      );
      // OpenCode may truncate long tool output, so match fields instead of parsing.
      return event!.part.state!.output!;
    };

    const search = tool('parallel-search');
    expect(search).toMatch(/"search_id": "search_\w+"/);
    expect(search).toMatch(/"url": "https?:\/\//);

    const extract = tool('parallel-fetch');
    expect(extract).toMatch(/"extract_id": "extract_\w+"/);
    expect(extract).toContain('"url": "https://parallel.ai');
  });
});

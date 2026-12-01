import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';

const packageDir = resolve(import.meta.dirname, '..');
const repo = resolve(packageDir, '../..');
const pi = join(packageDir, 'node_modules/.bin/pi');
const entry = join(packageDir, 'dist/index.js');
const model = process.env.PI_E2E_MODEL || 'openai/gpt-4o-mini';
const platformLoginDir =
  process.env.PLATFORM_LOGIN_DIR || join(homedir(), 'repos', 'code');
const statusCommand = 'parallel-login';

const cases = {
  web_search: {
    objective: 'Find the official Python asyncio documentation.',
    search_queries: ['Python asyncio official documentation'],
  },
  web_fetch: { urls: ['https://example.com/'] },
  web_research: {
    query:
      'What is example.com reserved for? Give one sentence and one source.',
    effort: 'low',
  },
};

type ToolName = keyof typeof cases;
type ToolEvent = {
  type: string;
  toolName?: string;
  isError?: boolean;
  result?: {
    content: { text?: string }[];
    details?: { effort?: string; responseId?: string };
  };
};
type WebResult = { url: string; excerpts?: string[]; full_content?: string };
type Credential = {
  type: string;
  access: string;
  refresh: string;
  expires: number;
};

function envVars(...names: string[]): NodeJS.ProcessEnv {
  return Object.fromEntries(names.map((name) => [name, process.env[name]]));
}

function readJson<T>(text: string, label: string): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`Invalid JSON from ${label}`);
  }
}

function run(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  label: string,
  timeout: number,
  readFailedOutput = false
) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: 'utf8',
    timeout,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (
    result.error ||
    result.status === null ||
    (!readFailedOutput && result.status !== 0)
  ) {
    throw new Error(
      `${label} failed (${(result.error as NodeJS.ErrnoException | undefined)?.code ?? result.signal ?? result.status})`
    );
  }
  return result.stdout;
}

function verifyRegistrations(cwd: string, env: NodeJS.ProcessEnv) {
  const output = run(
    'node',
    [
      '--input-type=module',
      '-e',
      `
        const { default: plugin } = await import(process.argv[1]);
        const tools = new Set(), commands = new Set();
        plugin({
          registerTool: ({ name }) => tools.add(name),
          registerCommand: (name) => commands.add(name),
          registerProvider() {}, on() {},
        });
        console.log(JSON.stringify({ tools: [...tools], commands: [...commands] }));
      `,
      pathToFileURL(entry).href,
    ],
    cwd,
    env,
    'Pi registration probe',
    30_000
  );
  const inventory = readJson<{ tools: string[]; commands: string[] }>(
    output.trim().split('\n').at(-1) ?? '',
    'Pi registration probe'
  );
  expect(inventory.tools.sort()).toEqual(Object.keys(cases).sort());
  expect(inventory.commands).toEqual([statusCommand]);
}

async function approveWithMagicLink(url: URL, root: string) {
  const query = url.searchParams;
  expect(
    url.origin === 'https://platform.parallel.ai' &&
      url.pathname === '/getServiceKeys/authorize' &&
      query.get('resource') === 'https://api.parallel.ai' &&
      query.get('scope') === '*' &&
      query.get('code_challenge_method') === 'S256',
    'Pi must request production Service Keys with PKCE'
  ).toBe(true);
  const redirect = parseUrl(query.get('redirect_uri') ?? '', 'Pi redirect');
  expect(
    redirect.protocol === 'http:' &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(redirect.hostname),
    'Pi OAuth redirect must be loopback'
  ).toBe(true);
  const output = run(
    'uv',
    [
      'run',
      '--quiet',
      '--locked',
      'python',
      'shapley/ui/scripts/platform_login.py',
      'authorize',
      '--url',
      url.href,
      '--include-pkce-result',
      '--expected-client-name',
      'Parallel for Pi',
      '--cdp',
      '',
      '--timeout',
      '25',
      '--screenshot',
      join(root, 'login-failure.png'),
    ],
    platformLoginDir,
    envVars(
      'PATH',
      'HOME',
      'LANG',
      'LC_ALL',
      'XDG_CACHE_HOME',
      'PLAYWRIGHT_BROWSERS_PATH',
      'SSL_CERT_FILE',
      'SSL_CERT_DIR',
      'HTTPS_PROXY',
      'HTTP_PROXY',
      'NO_PROXY',
      'FASTMAIL_TEST_EMAIL',
      'FASTMAIL_API_TOKEN'
    ),
    'platform_login.py authorize',
    120_000,
    true
  );
  const approval = readJson<{
    ok: boolean;
    redirect_url: string;
    stage?: string;
    error?: string;
  }>(output.trim().split('\n').at(-1) ?? '', 'platform_login.py');
  const stage = [
    'authorize',
    'request_link',
    'email',
    'open_link',
    'confirm',
    'redirect',
  ].find((value) => value === approval.stage);
  const error = ['Error', 'TimeoutError', 'StageError'].find(
    (value) => value === approval.error
  );
  expect(
    approval.ok === true,
    `Platform consent must succeed (${stage ?? 'unknown stage'}, ${error ?? 'see platform-login skill'})`
  ).toBe(true);
  const callback = parseUrl(approval.redirect_url, 'Platform callback');
  expect(
    callback.origin === redirect.origin &&
      callback.pathname === redirect.pathname &&
      callback.searchParams.get('state') === query.get('state'),
    'Platform callback must match Pi’s loopback redirect and state'
  ).toBe(true);
  const response = await fetch(callback, {
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  }).catch(() => {
    throw new Error('Could not deliver the OAuth callback to Pi');
  });
  expect(response.ok, 'Pi must accept the OAuth callback').toBe(true);
}

function parseUrl(value: string, label: string) {
  try {
    return new URL(value);
  } catch {
    throw new Error(`Invalid URL from ${label}`);
  }
}

const shellQuote = (value: string) =>
  "'" + value.replaceAll("'", "'\\''") + "'";

async function login(
  root: string,
  work: string,
  env: NodeJS.ProcessEnv,
  args: string[]
) {
  const capture = join(root, 'authorize-url');
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'xdg-open'),
    '#!/bin/sh\numask 077\nprintf "%s\\n" "$1" > "$PI_E2E_AUTHORIZE_URL"\n',
    { mode: 0o700 }
  );
  const child = spawn(
    'script',
    [
      '-qefc',
      `stty cols 120 rows 40; exec ${[pi, ...args].map(shellQuote).join(' ')}`,
      '/dev/null',
    ],
    {
      cwd: work,
      detached: true,
      env: {
        ...env,
        PATH: `${bin}:${env.PATH}`,
        PI_E2E_AUTHORIZE_URL: capture,
      },
    }
  );
  let output = '';
  let exited = false;
  let inputFailed = false;
  const closed = new Promise<number | null>((done) => {
    child.once('error', () => {
      inputFailed = true;
    });
    child.once('close', (status) => {
      exited = true;
      done(status);
    });
  });
  child.stdin.on('error', () => {
    inputFailed = true;
  });
  child.stderr.resume();
  child.stdout.on('data', (chunk: Buffer) => {
    output = (output + chunk.toString()).slice(-65_536);
  });
  const send = (command: string) => child.stdin.write(command + '\r');
  async function waitFor(check: () => boolean, label: string) {
    const deadline = Date.now() + 45_000;
    while (!check()) {
      if (exited || inputFailed)
        throw new Error(`Pi terminal closed waiting for ${label}`);
      if (Date.now() >= deadline)
        throw new Error(`Timed out waiting for ${label}`);
      await delay(100);
    }
  }
  try {
    await waitFor(() => output.includes('[Extensions]'), 'startup');
    send('/login parallel');
    await waitFor(
      () => output.includes('Sign in with an account'),
      'OAuth selection'
    );
    send('');
    await waitFor(
      () => existsSync(capture) && readFileSync(capture, 'utf8').trim() !== '',
      'browser URL'
    );
    await approveWithMagicLink(
      parseUrl(readFileSync(capture, 'utf8').trim(), 'Pi'),
      root
    );
    await waitFor(
      () => output.includes('Logged in to Parallel'),
      'login completion'
    );
    send(`/${statusCommand}`);
    await waitFor(
      () => output.includes('Parallel is authenticated'),
      `/${statusCommand}`
    );
    send('/quit');
    await waitFor(() => exited, 'clean shutdown');
    expect(await closed, 'Pi login exit status').toBe(0);
  } finally {
    if (!exited && child.pid) killTerminal(child.pid);
    await closed;
  }
}

function killTerminal(pid: number) {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
}

function checkTool(
  name: ToolName,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv
) {
  const prompt =
    `Call the ${name} tool exactly once with these arguments: ${JSON.stringify(cases[name])}. ` +
    'Do not use any other tool. Then reply done.';
  const output = run(
    pi,
    [
      ...args,
      '--model',
      model,
      '--mode',
      'json',
      '--no-tools',
      '--tools',
      name,
      prompt,
    ],
    cwd,
    env,
    name,
    180_000
  );
  const events = output
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => readJson<ToolEvent>(line, 'Pi event stream'));
  const result = events.find(
    (event) =>
      event.type === 'tool_execution_end' &&
      event.toolName === name &&
      !event.isError
  )?.result;
  expect(Boolean(result), `${name} must complete successfully`).toBe(true);
  const text = result?.content.map((item) => item.text ?? '').join('\n') ?? '';
  if (name === 'web_research') {
    const id = result?.details?.responseId;
    const prefix = `Response ID: ${id}\n\n`;
    expect(
      Boolean(
        id &&
          result?.details?.effort === 'low' &&
          text.startsWith(prefix) &&
          text.slice(prefix.length).trim()
      ),
      'Research must return a low-effort report with a response ID'
    ).toBe(true);
    return;
  }
  const { results } = readJson<{ results: WebResult[] }>(text, name);
  expect(
    results?.some((item) =>
      name === 'web_fetch'
        ? parseUrl(item.url, name).hostname === 'example.com' &&
          Boolean(
            item.excerpts?.some((excerpt) => excerpt.trim()) ||
              item.full_content?.trim()
          )
        : item.url.startsWith('https://') &&
          Boolean(item.excerpts?.some((excerpt) => excerpt.trim()))
    ),
    `${name} must return live results with content`
  ).toBe(true);
}

it('registers all cases, signs in, checks status, refreshes, and calls every Pi tool', async () => {
  for (const name of [
    'FASTMAIL_TEST_EMAIL',
    'FASTMAIL_API_TOKEN',
    'OPENAI_API_KEY',
  ]) {
    expect(Boolean(process.env[name]), `Missing ${name}`).toBe(true);
  }
  const root = mkdtempSync(join(tmpdir(), 'pi-e2e-'));
  try {
    const buildHome = join(root, 'build');
    const home = join(root, 'home');
    const work = join(root, 'work');
    for (const dir of [buildHome, home, work]) mkdirSync(dir);
    const baseEnv = envVars('PATH', 'LANG', 'LC_ALL');
    const buildEnv = { ...baseEnv, HOME: buildHome };
    run(
      'pnpm',
      [
        '--fail-if-no-match',
        '--filter',
        '@parallel-web/pi-extension...',
        'build',
      ],
      repo,
      buildEnv,
      'Pi build (run pnpm install --frozen-lockfile first)',
      180_000
    );
    verifyRegistrations(work, buildEnv);

    const agent = join(home, 'pi');
    const env = {
      ...baseEnv,
      ...envVars('SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS'),
      HOME: home,
      XDG_CONFIG_HOME: join(home, 'config'),
      XDG_DATA_HOME: join(home, 'data'),
      XDG_CACHE_HOME: join(home, 'cache'),
      XDG_STATE_HOME: join(home, 'state'),
      PI_CODING_AGENT_DIR: agent,
      PI_SKIP_VERSION_CHECK: '1',
      TERM: 'xterm-256color',
    };
    const args = ['-ne', '-e', entry, '--no-session'];
    const auth = join(agent, 'auth.json');
    const readAuth = () =>
      readJson<Record<string, Credential>>(
        readFileSync(auth, 'utf8'),
        'Pi auth store'
      );
    await login(root, work, env, args);
    const stored = readAuth();
    const before = stored.parallel;
    expect(
      Boolean(
        before?.type === 'oauth' &&
          before.access &&
          before.refresh &&
          before.expires > Date.now()
      ),
      'Pi must save a usable OAuth credential'
    ).toBe(true);
    writeFileSync(
      auth,
      JSON.stringify({ ...stored, parallel: { ...before, expires: 1 } })
    );

    const toolEnv = { ...env, OPENAI_API_KEY: process.env.OPENAI_API_KEY };
    checkTool('web_search', args, work, toolEnv);
    const after = readAuth().parallel;
    expect(
      Boolean(after?.access && after.access !== before.access),
      'Access token must change'
    ).toBe(true);
    expect(
      Boolean(after?.refresh && after.refresh !== before.refresh),
      'Rotated refresh token must be saved'
    ).toBe(true);
    expect(
      after?.expires,
      'New token must expire in the future'
    ).toBeGreaterThan(Date.now());
    for (const name of Object.keys(cases) as ToolName[]) {
      if (name !== 'web_search') checkTool(name, args, work, toolEnv);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

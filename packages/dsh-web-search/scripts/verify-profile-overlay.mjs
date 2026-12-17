import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include';

function argument(name) {
  const index = process.argv.indexOf(name);
  assert.notEqual(index, -1, `missing ${name}`);
  return resolve(process.argv[index + 1]);
}

async function load(path) {
  return parseEntryYaml(await readFile(path, 'utf8'));
}

function flatten(entries) {
  const rows = [];
  for (const entry of entries) {
    rows.push(entry);
    if (entry?.group === true && Array.isArray(entry.config))
      rows.push(...flatten(entry.config));
  }
  return rows;
}

function one(rows, id) {
  const matches = rows.filter((row) => row?.id === id);
  assert.equal(matches.length, 1, `expected exactly one ${id} row`);
  return matches[0];
}

const before = flatten(await load(argument('--before')));
const after = flatten(await load(argument('--after')));
const removed = flatten(await load(argument('--removed')));

assert.deepEqual(one(before, 'web'), one(after, 'web'));
assert.deepEqual(removed, before);
assert.equal(
  before.some((row) => row?.id === 'web-search-parallel'),
  false
);
assert.deepEqual(one(after, 'web-search-parallel'), {
  id: 'web-search-parallel',
  name: '@parallel-web/dsh-web-search',
});
assert.deepEqual(
  after.filter((row) => row?.id !== 'web-search-parallel'),
  before
);
process.stdout.write(
  'Plugin added without changing the native tools or provider settings.\n'
);

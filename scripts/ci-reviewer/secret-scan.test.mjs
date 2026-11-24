import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { scanTexts } from './secret-scan.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const prefix = 'sk-' + 'ant-';

test('a built prefix hits and a secret shorter than 8 characters does not', () => {
  assert.equal(scanTexts([`${prefix}example`], []), true);
  assert.equal(scanTexts(['plain text'], ['short']), false);
  assert.equal(scanTexts(['plain text'], ['1234567']), false);
  assert.equal(scanTexts(['xx12345678yy'], ['12345678']), true);
  assert.equal(scanTexts(['plain text'], []), false);
});

test('review sources do not contain a contiguous key prefix', () => {
  for (const name of readdirSync(here)) {
    if (!name.endsWith('.mjs') && !name.endsWith('.md') && !name.endsWith('.json')) continue;
    const text = readFileSync(join(here, name), 'utf8');
    assert.equal(text.includes(prefix), false, name);
  }
  const note = readFileSync(join(here, '../../docs/ci/ci-reviewer.md'), 'utf8');
  assert.equal(note.includes(prefix), false, 'docs/ci/ci-reviewer.md');
  const banned = [
    'gh' + 'p_',
    'gh' + 's_',
    'gh' + 'o_',
    'github' + '_pat_',
    '-----' + 'BEGIN',
    'ey' + 'J',
  ];
  for (const name of readdirSync(here)) {
    if (!name.endsWith('.mjs') && !name.endsWith('.md') && !name.endsWith('.json')) continue;
    const text = readFileSync(join(here, name), 'utf8');
    for (const shape of banned) assert.equal(text.includes(shape), false, `${name} ${shape}`);
  }
});

test('github tokens, a pem banner, and a jwt shape are secrets', () => {
  const ghp = 'gh' + 'p_' + '0123456789abcdef';
  const ghs = 'gh' + 's_' + '0123456789abcdef';
  const gho = 'gh' + 'o_' + '0123456789abcdef';
  const pat = 'github' + '_pat_' + '0123456789abcdef';
  const pem = '-----' + 'BEGIN PRIVATE KEY-----';
  const jwt = 'ey' + 'JhbGciOi.ey' + 'JzdWIiOi.signature';
  assert.equal(scanTexts([`note ${ghp}`], []), true);
  assert.equal(scanTexts([`note ${ghs}`], []), true);
  assert.equal(scanTexts([`note ${gho}`], []), true);
  assert.equal(scanTexts([`note ${pat}`], []), true);
  assert.equal(scanTexts([pem], []), true);
  assert.equal(scanTexts([jwt], []), true);
  assert.equal(scanTexts(['plain text'], []), false);
  assert.equal(scanTexts(['ey' + 'JhbGciOi.signature'], []), false);
});

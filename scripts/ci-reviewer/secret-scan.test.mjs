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
});

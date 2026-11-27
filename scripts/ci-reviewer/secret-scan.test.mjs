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

// Round 3, item A3 of the orchestrator's addendum: the token shape was found
// by one expression whose time grew with the square of a run of token
// characters. The text is now split at its dots and each part is read once.

const HEAD = 'ey' + 'J';
/** The expression as it stood before round 3, kept here to compare the two. */
const OLD_TOKEN_SHAPE = new RegExp(`${HEAD}[A-Za-z0-9_-]*\\.${HEAD}[A-Za-z0-9_-]*\\.[A-Za-z0-9_-]{8,}`);

/** Numbers in [0, 1) from a seed, so that a text that differs can be found again. */
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

test('the token shape is found in exactly the texts the old expression found it in', () => {
  // Pieces of a token and what breaks one. None of them makes a key prefix or
  // a banner, so the scan answers for the token shape alone.
  const pieces = [HEAD, HEAD, 'e', 'y', 'J', '.', '.', '.', 'a', 'Z', '0', '9', '_', '-', ' ', '\n', ':', '/', 'abcdefgh', 'x'];
  const random = seeded(20261125);
  const pick = (items) => items[Math.floor(random() * items.length)];
  const counts = { found: 0, clean: 0 };
  const compare = (text) => {
    const before = OLD_TOKEN_SHAPE.test(text);
    if (scanTexts([text], []) !== before) assert.fail(`the scan and the old expression differ on ${JSON.stringify(text)}`);
    counts[before ? 'found' : 'clean'] += 1;
  };
  // Texts of up to 16 pieces in any order.
  for (let index = 0; index < 60000; index += 1) {
    let text = '';
    const length = 1 + Math.floor(random() * 16);
    for (let piece = 0; piece < length; piece += 1) text += pieces[Math.floor(random() * pieces.length)];
    compare(text);
  }
  // Texts built around the shape: three parts and two dots. Each of the five is
  // whole three times in four and broken otherwise, so about a quarter of the
  // texts hold the shape and most of the rest miss it by one part.
  const chars = (length) => {
    let text = '';
    for (let char = 0; char < length; char += 1) text += pick(['a', 'Z', '0', '_', '-', 'e', 'y', 'J']);
    return text;
  };
  const either = (whole, broken) => (random() < 0.75 ? pick(whole) : pick(broken));
  for (let index = 0; index < 60000; index += 1) {
    const r = (most) => Math.floor(random() * (most + 1));
    const first = either([`${HEAD}${chars(r(3))}`, `${chars(r(3))}${HEAD}${chars(r(3))}`, `x:${HEAD}`, HEAD], [`${HEAD} ${chars(r(2))}`, chars(r(4)), '', `${HEAD}:`]);
    const dot1 = either(['.'], ['..', ':', '', ' .']);
    const second = either([`${HEAD}${chars(r(3))}`, HEAD], [`x${HEAD}`, `${HEAD} ${chars(r(2))}`, chars(r(3)), '']);
    const dot2 = either(['.'], ['..', ' ', '', ':.']);
    const third = either([chars(8 + r(4)), `${chars(8)}.${chars(r(3))}`, `${chars(9)} x`], [chars(r(7)), `${chars(r(5))}.${chars(5)}`, `${chars(4)} ${chars(6)}`]);
    compare(`${pick(['', 'note ', '.', '\n'])}${first}${dot1}${second}${dot2}${third}`);
  }
  // The control: both answers occur often, so the comparison is not empty.
  assert.ok(counts.found > 5000 && counts.clean > 5000, JSON.stringify(counts));
  // Each condition of the shape, at its edge.
  const part = (text) => scanTexts([text], []);
  assert.equal(part(`${HEAD}a.${HEAD}b.12345678`), true);
  assert.equal(part(`${HEAD}a.${HEAD}b.1234567`), false, 'seven characters after the second dot');
  assert.equal(part(`${HEAD}a.${HEAD}b.1234567.8`), false, 'a dot inside the last part');
  assert.equal(part(`x ${HEAD}a.${HEAD}b.12345678`), true, 'a head after a space');
  assert.equal(part(`${HEAD} a.${HEAD}b.12345678`), false, 'a space between the head and the dot');
  assert.equal(part(`zz${HEAD}a.${HEAD}b.12345678`), true, 'a head inside a run of token characters');
  assert.equal(part(`${HEAD}a.x${HEAD}b.12345678`), false, 'the middle part must start with the head');
  assert.equal(part(`${HEAD}a.${HEAD}b c.12345678`), false, 'the middle part must be token characters only');
  assert.equal(part(`${HEAD}a..${HEAD}b.12345678`), false, 'two dots in a row');
  assert.equal(part(`a.${HEAD}a.${HEAD}b.12345678`), true, 'a part before the token');
});

test('the token shape is read in under one second in 100,000 characters and in a file of 200 KB on one line', () => {
  for (const size of [100000, 200 * 1024]) {
    const shapes = {
      'the head again and again': HEAD.repeat(Math.ceil(size / 3)).slice(0, size),
      'the head again and again, with a dot after each': `${HEAD}a.`.repeat(Math.ceil(size / 5)).slice(0, size),
      'the head again and again, then a space': `${HEAD.repeat(Math.ceil(size / 3)).slice(0, size - 1)} `,
    };
    for (const [name, text] of Object.entries(shapes)) {
      const started = performance.now();
      const found = scanTexts([text], []);
      const ms = performance.now() - started;
      assert.ok(ms < 1000, `${name}, ${size} characters: ${Math.round(ms)} ms`);
      assert.equal(found, false, name);
    }
    // The control: a token at the end of such a text is still found, as fast.
    const started = performance.now();
    assert.equal(scanTexts([`${HEAD.repeat(Math.ceil(size / 3))} ${HEAD}abc.${HEAD}def.signature`], []), true);
    assert.ok(performance.now() - started < 1000);
  }
});

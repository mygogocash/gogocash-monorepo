import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findRelativeLinks } from './links.mjs';

describe('findRelativeLinks', () => {
  it('finds relative markdown targets', () => {
    assert.deepEqual(
      findRelativeLinks('see [a](./offer.md) and [b](../ledger/wallet-state.md)'),
      ['./offer.md', '../ledger/wallet-state.md'],
    );
  });

  it('ignores absolute URLs and bare anchors', () => {
    assert.deepEqual(findRelativeLinks('[x](https://example.com/a.md) [y](#section)'), []);
  });

  it('returns an empty array for a body with no links', () => {
    assert.deepEqual(findRelativeLinks('# Heading\n\nplain prose.\n'), []);
  });
});

describe('findRelativeLinks — parsing edge cases', () => {
  it('ignores links inside fenced code blocks', () => {
    const body = [
      'real [a](./real.md)',
      '```md',
      'example [b](./example.md)',
      '```',
      'also real [c](./also.md)',
    ].join('\n');
    assert.deepEqual(findRelativeLinks(body), ['./real.md', './also.md']);
  });

  it('handles angle-bracket targets containing parentheses', () => {
    const body = '[route](<../src/app/(admin)/(others)/page.tsx>)';
    assert.deepEqual(findRelativeLinks(body), ['../src/app/(admin)/(others)/page.tsx']);
  });

  it('ignores file:// links — they are local paths, not repo links', () => {
    assert.deepEqual(findRelativeLinks('[pitch](file:///Users/someone/x.pdf)'), []);
  });
});

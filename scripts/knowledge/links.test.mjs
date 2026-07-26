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

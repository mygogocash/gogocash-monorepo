import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseFrontmatter } from './frontmatter.mjs';

describe('parseFrontmatter', () => {
  it('throws when the file has no opening fence', () => {
    assert.throws(
      () => parseFrontmatter('# Just a heading\n', 'a.md'),
      /a\.md: missing YAML frontmatter/,
    );
  });

  it('throws on an unknown field', () => {
    const src = '---\ntype: Policy\nauthor: kunanon\n---\nbody\n';
    assert.throws(() => parseFrontmatter(src, 'b.md'), /unknown frontmatter field "author"/);
  });

  it('splits on the first colon so URLs and timestamps survive', () => {
    const src =
      '---\ntype: Flow\nresource: https://api.gogocash.co/agent/v1/gototrack/timeline\n' +
      'timestamp: 2026-07-26T00:00:00Z\n---\n';
    const { data } = parseFrontmatter(src, 'd.md');
    assert.equal(data.resource, 'https://api.gogocash.co/agent/v1/gototrack/timeline');
    assert.equal(data.timestamp, '2026-07-26T00:00:00Z');
  });

  it('parses scalars, arrays, and returns the body', () => {
    const src = '---\ntype: Policy\ntitle: X\ntags: [audience:internal, cashback]\n---\nhello\n';
    const { data, body } = parseFrontmatter(src, 'c.md');
    assert.equal(data.type, 'Policy');
    assert.deepEqual(data.tags, ['audience:internal', 'cashback']);
    assert.equal(body, 'hello\n');
  });
});

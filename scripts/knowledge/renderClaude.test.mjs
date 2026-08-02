import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderClaudeMd } from './renderClaude.mjs';

const concepts = [
  {
    file: 'knowledge/practice/index.md',
    data: { type: 'Index', title: 'Practice' },
    body: '# Practice\n\nDirective governs agents. Policy governs the system.\n',
  },
  {
    file: 'knowledge/practice/role.md',
    data: { type: 'Directive', title: 'Role and voice' },
    body: '# Role and voice\n\nYou are the CTO. Lock in and cook.\n',
  },
  {
    file: 'knowledge/practice/context-headroom.md',
    data: { type: 'Directive', title: 'Context headroom' },
    body: '# Context headroom\n\nPreserve 40%+ headroom.\n',
  },
  {
    file: 'knowledge/practice/cost-budget.md',
    data: { type: 'Policy', title: 'Cost budget' },
    body: '# Cost budget\n\nRunway is an engineering constraint.\n',
  },
  {
    file: 'knowledge/cashback/offer.md',
    data: { type: 'Entity', title: 'Offer' },
    body: '# Offer\n\nShould not appear.\n',
  },
];

describe('renderClaudeMd', () => {
  it('emits a do-not-edit banner pointing at the tree', () => {
    const out = renderClaudeMd(concepts);
    assert.match(out, /DO NOT EDIT/);
    assert.match(out, /knowledge\/practice/);
    assert.match(out, /Superpower & Credit-Optimized Edition/);
  });

  it('inlines full concept bodies, not just descriptions', () => {
    const out = renderClaudeMd(concepts);
    assert.match(out, /You are the CTO\. Lock in and cook\./);
    assert.match(out, /Preserve 40%\+ headroom\./);
  });

  it('excludes concepts outside knowledge/practice', () => {
    const out = renderClaudeMd(concepts);
    assert.doesNotMatch(out, /Should not appear/);
  });

  it('puts role first, not alphabetically first', () => {
    const out = renderClaudeMd(concepts);
    assert.ok(out.indexOf('Lock in and cook') < out.indexOf('Preserve 40%'));
  });

  it('puts every Directive before every Policy', () => {
    const out = renderClaudeMd(concepts);
    assert.ok(out.indexOf('Preserve 40%') < out.indexOf('Runway is an engineering'));
  });

  it('rewrites relative links to be repo-root relative', () => {
    const withLinks = [
      {
        file: 'knowledge/practice/role.md',
        data: { type: 'Directive', title: 'Role' },
        body:
          '# Role\n\nSee [sibling](./loop-reconciliation.md) and ' +
          '[cousin](../cashback/offer.md) and [web](https://example.com/a.md).\n',
      },
    ];
    const out = renderClaudeMd(withLinks);
    assert.match(out, /\(knowledge\/practice\/loop-reconciliation\.md\)/);
    assert.match(out, /\(knowledge\/cashback\/offer\.md\)/);
    // Absolute URLs must survive untouched.
    assert.match(out, /\(https:\/\/example\.com\/a\.md\)/);
    // No sibling- or parent-relative link may leak into the generated file.
    assert.doesNotMatch(out, /\]\(\.\.?\//);
  });

  it('is deterministic and order-independent', () => {
    const out = renderClaudeMd(concepts);
    assert.equal(typeof out, 'string');
    assert.ok(out.length > 0);
    const shuffled = [concepts[3], concepts[1], concepts[4], concepts[0], concepts[2]];
    assert.equal(renderClaudeMd(shuffled), out);
  });
});

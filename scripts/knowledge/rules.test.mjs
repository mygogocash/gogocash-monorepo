import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkConcept } from './rules.mjs';

const valid = { type: 'Policy', tags: ['audience:internal', 'cashback'] };

describe('checkConcept', () => {
  it('accepts a valid concept', () => {
    assert.deepEqual(checkConcept('a.md', valid), []);
  });

  it('rejects a missing type', () => {
    const errors = checkConcept('a.md', { tags: ['audience:internal'] });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /missing required field "type"/);
  });

  it('accepts Directive — a rule about how an agent works', () => {
    assert.deepEqual(checkConcept('a.md', { ...valid, type: 'Directive' }), []);
  });

  it('rejects a type outside the vocabulary', () => {
    const errors = checkConcept('a.md', { ...valid, type: 'Widget' });
    assert.match(errors[0], /unknown type "Widget"/);
  });

  it('rejects zero audience tags', () => {
    const errors = checkConcept('a.md', { type: 'Policy', tags: ['cashback'] });
    assert.match(errors[0], /exactly one audience: tag, found 0/);
  });

  it('rejects two audience tags', () => {
    const errors = checkConcept('a.md', {
      type: 'Policy',
      tags: ['audience:public', 'audience:internal'],
    });
    assert.match(errors[0], /exactly one audience: tag, found 2/);
  });

  it('rejects an unrecognised audience value', () => {
    const errors = checkConcept('a.md', { type: 'Policy', tags: ['audience:partner'] });
    assert.match(errors[0], /invalid audience tag "audience:partner"/);
  });

  it('treats a missing tags field as zero audience tags, not a crash', () => {
    const errors = checkConcept('a.md', { type: 'Policy' });
    assert.match(errors[0], /exactly one audience: tag, found 0/);
  });
});

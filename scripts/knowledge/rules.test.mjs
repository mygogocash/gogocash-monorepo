import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkConcept, checkResource, checkPublicTodos } from './rules.mjs';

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

describe('checkResource', () => {
  it('accepts a concept with no resource at all', () => {
    assert.deepEqual(checkResource('a.md', { type: 'Policy' }), []);
  });

  it('accepts a resource that points at a known agent route', () => {
    const data = { resource: 'https://api.gogocash.co/agent/v1/gototrack/timeline' };
    assert.deepEqual(checkResource('a.md', data), []);
  });

  it('rejects a resource under /agent/v1/ that matches no known route', () => {
    const data = { resource: 'https://api.gogocash.co/agent/v1/gototrack/refund' };
    const errors = checkResource('a.md', data);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /unknown agent route "\/agent\/v1\/gototrack\/refund"/);
  });

  it('ignores a resource outside the agent surface', () => {
    assert.deepEqual(checkResource('a.md', { resource: 'https://gogocash.co/learn' }), []);
  });

  it('rejects a resource that is not a parseable URL', () => {
    const errors = checkResource('a.md', { resource: '/agent/v1/gototrack/timeline' });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /resource is not a valid URL/);
  });
});

describe('checkPublicTodos', () => {
  const pub = { tags: ['audience:public'] };
  const int = { tags: ['audience:internal'] };

  it('rejects a public concept with an unanswered founder TODO', () => {
    const errors = checkPublicTodos('a.md', pub, 'text\n<!-- TODO(founder): decide -->\n');
    assert.equal(errors.length, 1);
    assert.match(errors[0], /unanswered TODO\(founder\)/);
  });

  it('allows an internal concept to carry a founder TODO', () => {
    assert.deepEqual(checkPublicTodos('a.md', int, '<!-- TODO(founder): later -->'), []);
  });

  it('allows a public concept with no TODO', () => {
    assert.deepEqual(checkPublicTodos('a.md', pub, 'all settled'), []);
  });

  it('ignores an ordinary TODO that is not addressed to the founder', () => {
    assert.deepEqual(checkPublicTodos('a.md', pub, '// TODO tidy this up'), []);
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { agentsMdHeadError, renderAgentsMd } from './render.mjs';

const concepts = [
  {
    file: 'knowledge/index.md',
    data: { type: 'Index', title: 'Root' },
    body: '',
  },
  {
    file: 'knowledge/cashback/index.md',
    data: { type: 'Index', title: 'Cashback' },
    body: '',
  },
  {
    file: 'knowledge/cashback/rate-display.md',
    data: { type: 'Policy', title: 'Rate display', description: 'Compact 2.02%.' },
    body: '',
  },
  {
    file: 'knowledge/gototrack/activation.md',
    data: {
      type: 'Flow',
      title: 'Activation',
      description: 'Never compose a deeplink.',
      tags: ['audience:public', 'money-path'],
    },
    body: '',
  },
];

describe('renderAgentsMd', () => {
  it('emits a do-not-edit banner naming the generator', () => {
    const out = renderAgentsMd(concepts);
    assert.match(out, /DO NOT EDIT/);
    assert.match(out, /knowledge:generate/);
  });

  it('points agents at the docs/agents/lessons/ folder before work', () => {
    const out = renderAgentsMd(concepts);
    assert.match(out, /docs\/agents\/lessons\//);
    assert.match(out, /read-only archive/);
    assert.match(out, /agent-lessons/);
  });

  it('lists money-path concepts in a hard rules block', () => {
    const out = renderAgentsMd(concepts);
    const rules = out.slice(out.indexOf('## Hard rules'), out.indexOf('## cashback'));
    assert.match(rules, /Never compose a deeplink\./);
    // Non money-path concepts must not appear in the rules block.
    assert.doesNotMatch(rules, /Compact 2\.02%/);
  });

  it('groups concepts under their domain, alphabetically', () => {
    const out = renderAgentsMd(concepts);
    assert.ok(out.indexOf('## cashback') < out.indexOf('## gototrack'));
  });

  it('lists every non-Index concept with its path', () => {
    const out = renderAgentsMd(concepts);
    assert.match(out, /Rate display.*Compact 2\.02%.*knowledge\/cashback\/rate-display\.md/s);
  });

  it('omits Index concepts from the listing — they are navigation, not facts', () => {
    const out = renderAgentsMd(concepts);
    assert.doesNotMatch(out, /knowledge\/cashback\/index\.md/);
  });

  it('is deterministic', () => {
    const out = renderAgentsMd(concepts);
    // Guard against a false green: undefined === undefined would pass otherwise.
    assert.equal(typeof out, 'string');
    assert.ok(out.length > 0);
    assert.equal(out, renderAgentsMd(concepts));
  });

  it('is order-independent — shuffled input renders identically', () => {
    const shuffled = [concepts[3], concepts[0], concepts[2], concepts[1]];
    const out = renderAgentsMd(shuffled);
    assert.equal(typeof out, 'string');
    assert.equal(out, renderAgentsMd(concepts));
  });
});

describe('agentsMdHeadError', () => {
  it('returns null when Hard rules and lessons pointer fit within the limit', () => {
    const content = '# AGENTS.md\n\nSee docs/agents/lessons/.\n\n## Hard rules\n\n- Rule 1\n\n## admin\n\n- Admin\n';
    assert.equal(agentsMdHeadError(content, 100), null);
  });

  it('returns an error when Hard rules end past the limit', () => {
    const content = '# AGENTS.md\n\nSee docs/agents/lessons/.\n\n## Hard rules\n\n- Rule 1 is longer than fifty chars\n\n## admin\n';
    const err = agentsMdHeadError(content, 50);
    assert.match(err, /^AGENTS\.md: the Hard rules end at character \d+; keep them within the first 50 characters \(Grok CLI reads only that much of each file\)$/);
  });

  it('returns an error when the Hard rules heading is missing', () => {
    const content = '# AGENTS.md\n\nSee docs/agents/lessons/.\n\n## admin\n\n- Admin\n';
    assert.equal(agentsMdHeadError(content, 100), 'AGENTS.md has no "## Hard rules" section');
  });

  it('returns an error when the lessons pointer appears only after the limit', () => {
    const content = '# AGENTS.md\n\n## Hard rules\n\n- Rule\n\n## admin\n\nSee docs/agents/lessons/.\n';
    assert.equal(
      agentsMdHeadError(content, 50),
      'AGENTS.md: the lessons pointer is not within the first 50 characters',
    );
  });
});

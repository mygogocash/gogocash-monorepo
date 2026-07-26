import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AGENT_ROUTES, isAgentRoute } from './agentRoutes.js';

describe('agentRoutes', () => {
  it('lists the four agent routes served by gototrack-agent.controller.ts', () => {
    assert.deepEqual(
      [...AGENT_ROUTES],
      [
        '/agent/v1/gototrack/merchants/search',
        '/agent/v1/gototrack/match-merchant',
        '/agent/v1/gototrack/activate-cashback',
        '/agent/v1/gototrack/timeline',
      ],
    );
  });

  it('accepts a known route', () => {
    assert.equal(isAgentRoute('https://api.gogocash.co/agent/v1/gototrack/timeline'), true);
  });

  it('rejects an invented route under the agent prefix', () => {
    assert.equal(isAgentRoute('https://api.gogocash.co/agent/v1/gototrack/refund'), false);
  });

  it('ignores a non-agent URL', () => {
    assert.equal(isAgentRoute('https://gogocash.co/learn'), false);
  });

  it('rejects a malformed URL without throwing', () => {
    assert.equal(isAgentRoute('not a url'), false);
  });

  it('stays in sync with the knowledge validator route list', async () => {
    // rules.mjs is untyped JS outside this package's rootDir, so the specifier is
    // computed to keep tsc from demanding a declaration file. Resolving against
    // import.meta.url works from both src/ and the compiled dist/ (same depth).
    const rulesUrl = new URL('../../../scripts/knowledge/rules.mjs', import.meta.url).href;
    const rules: { AGENT_ROUTES: string[] } = await import(rulesUrl);
    assert.deepEqual([...AGENT_ROUTES], rules.AGENT_ROUTES);
  });
});

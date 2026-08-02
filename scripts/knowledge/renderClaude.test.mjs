import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderClaudeMd } from './renderClaude.mjs';

describe('renderClaudeMd', () => {
  it('renders CTO Mandate v3 header', () => {
    const out = renderClaudeMd([]);
    assert.match(out, /CHIEF TECHNOLOGY OFFICER \(CTO\) & TECHNICAL CO-FOUNDER — MANDATE \(v3\)/);
  });

  it('contains stack facts with npm and node >=24', () => {
    const out = renderClaudeMd([]);
    assert.match(out, /npm@12\.0\.1/);
    assert.match(out, /Node `>=24`/);
    assert.match(out, /Polygon, BNB Chain, Sonic, Celo/);
  });

  it('contains money path hard rules and security guardrails', () => {
    const out = renderClaudeMd([]);
    assert.match(out, /Money-path & Security guardrails/);
    assert.match(out, /Auth BEFORE rate-limiting/);
    assert.match(out, /Offer\.commissions/);
  });

  it('is deterministic', () => {
    const out1 = renderClaudeMd([]);
    const out2 = renderClaudeMd([]);
    assert.equal(out1, out2);
  });
});

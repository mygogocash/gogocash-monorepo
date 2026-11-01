---
type: Directive
title: Quality sample loop
description: Daily read-only merged-PR sample, and when a finding must become a type or lint rule.
tags: [audience:internal, quality, sample-review]
timestamp: 2026-10-31T00:00:00Z
---

# Quality sample loop

## Daily sampler (read-only)

```bash
node scripts/sample-merged.mjs --dry-run   # select only
node scripts/sample-merged.mjs             # write knowledge/quality/samples/YYYY-MM-DD.md
```

- Looks at merges from the last 24 hours.
- Picks about five PRs, weighted toward higher risk tiers (uses
  `scripts/risk-tier.mjs` when present; otherwise a path heuristic).
- Writes a review stub under `knowledge/quality/samples/`. Open that file
  in a **draft** PR. Do **not** comment on the merged PRs themselves.

## Mistake → structure

When the same finding class appears twice in sample reviews, the next PR
must be a type or lint rule — not another one-off point fix.

### First encode: money

- Type: `packages/contracts/src/money.ts` — branded `MinorUnits<C>`,
  `toSatang`, `sumByCurrency`.
- Lint ratchet: `scripts/lint-money-arithmetic.mjs` with baseline
  `scripts/lint-baselines/money-arithmetic.json`. New raw `.reduce`
  additions over amount/payout/satang/balance fields fail; existing hits
  are grandfathered.
- **Protected (skipped by the ratchet, no mass refactor):**
  `withdraw/*`, rewards, referral, auto-pick.

Call-site migration of grandfathered findings is a separate, founder-gated
lane of small low-tier PRs.

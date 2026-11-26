# Point RISK_TIER_CONFIG at a scratch copy when mutating hidden-code tests

- Lesson: Point `RISK_TIER_CONFIG` at your scratch config copy when running mutants against the hidden-code tests in `scripts/risk-tier.test.mjs` (unlike the older `#6986` tests, which ignore it).
- Why: The hidden-code tests honor `RISK_TIER_CONFIG` (`scripts/risk-tier.test.mjs:372`), so mutating a scratch copy with that env set drops pass counts from 24 to 22 while keeping the repo blob untouched.
- Source: #6990 (`notes/reviews/6990-fa6d12a-firstpass.md`)

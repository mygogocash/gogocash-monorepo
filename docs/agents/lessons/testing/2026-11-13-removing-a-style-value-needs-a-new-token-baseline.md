# Removing a hard-coded style value fails the design token ratchet until the baseline is rewritten

- Lesson: Deleting a style that held hard-coded numbers (for example a `radius 12` / `spacing 12` block) leaves stale entries in `scripts/design-tokens/baseline.app.json`, and `design-token-ratchet.test.ts` fails on them. Run `npm run design-tokens:baseline` from the repo root and commit the rewritten baseline; leave `policy.json` alone.
- Why: The ratchet fails on stale entries as well as new ones, so a cleanup looks like a regression.
- Source: #3115 (claim form round 2: failed-send lines and the hidden receipt box, 13 Nov 2026)

# Bugbot review rules (GoGoCash)

File-only rules for Cursor Bugbot when enabled on this repo. **Do not treat this
file as authorization to enable Bugbot** — that is a founder account/cost
decision. Until then, humans and agents still use these rules for fresh-context
review.

## Money units

- Prefer integer **minor units** (satang for THB, equivalent scale for other
  currencies). Do not mix satang and THB major units in the same sum or compare.
- No mixed-currency sums: never add amounts across currencies in one
  accumulator. Sum per currency (or fail closed), then render.
- Wallet / withdraw / conversion nets follow FeeRate + Max-cap rules; do not
  invent float baht arithmetic on money paths.

## Founder-locked (no-touch without an explicit gate)

Do not expand a review or fix into these paths unless the founder named them:

- `apps/api/src/brand/brand.service.ts` and brand terms history
- `withdraw/*` (api, admin, app)
- rewards / referral totals and referral cash bonus
- admin delete flows
- catalog stock
- programme hold
- auto-pick and program order
- Automerge refuses founder-locked paths, `.depot/**`, `scripts/risk-tier.*`, `scripts/ci/main-push-reuse.mjs`, and every repo file that script imports (`founder-locked path; founder merges`). A test in `scripts/risk-tier.test.mjs` computes those imports from the source and fails when one is not locked. No CI job runs it yet, so run it when that script or a file it imports changes, and read any new import in the diff yourself.

## Test-first

- New or changed executable behavior: RED → GREEN with a pinning test.
- Bug fixes: smallest reliable regression test before the fix when feasible.
- Do not weaken assertions, skip gates, or lower coverage to manufacture green.

## Hooks and CI

- Never recommend `git commit --no-verify` or `git push --no-verify` unless the
  founder explicitly accepts a verified false positive or overload bypass.
- Local `.githooks/*` are early gates; Depot CI (`ci-gate` + DevSecOps) is the
  server-side gate. Both matter.

## Review posture

- Prefer smallest diff that proves the outcome.
- Call out money, auth, PII, and secret-handling findings as blocking.
- Do not propose prod, env, flag, or DB mutations from a Bugbot comment.

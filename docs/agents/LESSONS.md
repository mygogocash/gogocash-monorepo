# Agent lessons

Short, reusable pitfalls for agents working this monorepo. **Read the area
that matches your task before you edit.** When you learn something durable in a
PR, append one entry here in the **same PR** (or write `none` in the PR
template).

Do not copy skill or knowledge bodies — link them. Keep each entry to three
bullets. Format is enforced by `npm run check:lessons` (warn-only; not a CI
gate). See [agent-lessons](../../knowledge/practice/agent-lessons.md).

Required shape under each `##` area:

```md
### YYYY-MM-DD — short title
- Lesson: what to do (or not do)
- Why: what breaks if ignored
- Source: #NNNN (optional R-row / note)
```

Areas: `admin` · `api` · `app` · `money` · `CI` · `testing`

---

## admin

### 2026-10-31 — Fee coupon writes follow the list Thailand rule
- Lesson: Creating, editing, and switching off fee coupons must honour the same Thailand list/filter rule as the list view.
- Why: A region admin without TH could still mutate a coupon it could no longer list, and see Used counts that belong elsewhere.
- Source: #4829 (R106), #4818

### 2026-07-26 — Admin without API URL is mock-only
- Lesson: Set `NEXT_PUBLIC_API_URL` before trusting admin behaviour; mock ids and commission shapes are not production.
- Why: In-memory `/api/mock` never reaches Mongo or the customer app, and plain-string commissions hide Involve parsing bugs.
- Source: #938; see [mock-mode](../../knowledge/admin/mock-mode.md)

## api

### 2026-10-31 — Prefer coded exceptions on duplicate-key races
- Lesson: Duplicate-key losers on identity/social-link paths must throw the same coded exception as the pre-check path (message alone is not enough).
- Why: Clients and CS triage on `code`; a bare message looks like an unclassified 500/race.
- Source: #4556, #4564; see [guard-ordering](../../knowledge/identity/guard-ordering.md)

## app

### 2026-10-31 — Cloud VM Node and Mongo caveats before local proof
- Lesson: Use the nvm Node (>=24), not `/exec-daemon` Node 22; start local Mongo as replica set `rs0`.
- Why: Native ABI mismatch and `MONGO_URI` with `replicaSet=rs0` fail closed without that setup.
- Source: #4881; see [cursor-cloud](../../knowledge/delivery/cursor-cloud.md)

## money

### 2026-10-31 — Measure before non-THB referral money moves
- Lesson: Run the founder read-only USD referral purchase count before allowing or promoting USD bonuses; park other THB-labelled splits until the count exists.
- Why: R108/R110 — measure-first before money moves; nothing shows a non-THB bonus today.
- Source: #4829 (R108, R110)

### 2026-10-31 — Split referral insights and payout ledger by currency
- Lesson: Bonus paid / payout ledger lines must not show another currency under a THB label; other-currency lines sit below the THB footer.
- Why: Screen readers and operators hear the unit next to the figure; mixed units under THB mislead payouts.
- Source: #4829 (R107, R109), #4822, #4826

### 2026-10-31 — New money sums use MinorUnits helpers, not raw reduce
- Lesson: Prefer `@gogocash/contracts` `MinorUnits` / `sumByCurrency`; do not add raw `.reduce` over amount/fee/balance fields. Do not refactor locked `withdraw/*`, rewards, referral, or auto-pick without a founder gate.
- Why: Currency mix and float drift; `scripts/lint-money-arithmetic.mjs` ratchets new hits while grandfathering the baseline.
- Source: #4889

## CI

### 2026-10-31 — Images Depot scan can fail while DevSecOps is green
- Lesson: Treat a red `Images (Depot → GHCR) / Candidate · scan · promote digest` as possibly Trivy fresh-DB / ignore-expiry noise before rewriting product code; check `.trivyignore.yaml` and the Images workflow note.
- Why: Images warms a fresh DB every run; DevSecOps can restore a same-day cache and miss a brand-new advisory. Fail-closed on purpose — do not “fix” with `continue-on-error`.
- Source: #4879; see [ci-workflows](../../knowledge/delivery/ci-workflows.md), [security-baseline](../../knowledge/practice/security-baseline.md)

### 2026-10-31 — Run npm ci before push on Cloud snapshots
- Lesson: Always `npm ci` at the start of a Cloud lane so knip and lockfile tools match CI (snapshot knip can false-fail `@svgr/webpack`).
- Why: Pre-built VM snapshots drift from the lockfile; pre-push knip then fails for the wrong reason.
- Source: #4881; W44 lanes brief

## testing

### 2026-10-31 — RED must fail the intended behaviour
- Lesson: Prove the new test fails for the missing behaviour on main (or a mutant), not for missing deps, syntax, or unrelated breakage — then make it green.
- Why: False-red tests ship as theatre and hide real regressions.
- Source: #938; see [lock-in-loop](../../knowledge/practice/lock-in-loop.md), CLAUDE.md §7

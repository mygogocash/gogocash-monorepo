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

### 2026-10-31 — Notice delivery finality is the stored line
- Lesson: After a crash mid-notice, read finality from the stored delivery line; idempotent delivery claims use a unique index that is never released.
- Why: Retrying as if the claim were free re-sends or races the unique index; the stored line is the source of truth.
- Source: #4887

## app

### 2026-10-31 — Cloud VM Node and Mongo caveats before local proof
- Lesson: Use the nvm Node (>=24), not `/exec-daemon` Node 22; start local Mongo as replica set `rs0`.
- Why: Native ABI mismatch and `MONGO_URI` with `replicaSet=rs0` fail closed without that setup.
- Source: #4881; see [cursor-cloud](../../knowledge/delivery/cursor-cloud.md)

### 2026-11-04 — Wallet reason English is shared with the API
- Lesson: To reword a wallet reason or take-back line for members, map the existing English to new words in the app (see `screens/guide/wallet/walletBrandWords.ts`); never change the English in `walletTransactions.ts`.
- Why: The same English is stored on the API's take-back lines and read by admin, so a reworded key stops translating those lines and breaks API and admin tests.
- Source: order-status info pages (owner 2026-11-04)

### 2026-11-04 — Catalog English must be unique across keys
- Lesson: After adding `mobile-overlay.*.json` lines, scan the English file for a value held by more than one key and rename the new English if it clashes.
- Why: `tc()` looks up by English text, so two keys with one English value show one of the two Thai readings on both screens, with no test failing.
- Source: order-status info pages ("Taken back" clash)

### 2026-11-04 — No prettier --write in apps/app
- Lesson: apps/app has no prettier config; never run `prettier --write` there (defaults rewrap to 80), and never with a glob. If it happens, `git merge-file --theirs HEAD-copy prettier(HEAD) prettier(current)` keeps only the real edits.
- Why: One glob rewrapped five untouched files and grew a 20-line change to 420 lines of churn.
- Source: order-status info pages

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

### 2026-10-31 — Never sum money across currencies
- Lesson: THB totals only THB rows; other currencies stay separate A–Z and are never converted into THB; unreadable currency is its own bucket; when every row is THB the bytes stay identical to the prior all-THB path; normalise with `$toUpper` before grouping.
- Why: Mixed-currency sums invent money; case drift (`thb`/`THB`) double-counts or splits the same unit. Guardrail candidate: money-arithmetic lint / `MinorUnits` (open #4889).
- Source: #4798, #4822, #4826, #4839, #4859, #4844 (for #4361/#4378); #4831 (case)

### 2026-10-31 — Voided MyCashback companion is not live
- Lesson: Companion queries must use shared `liveCompanionMongoFilter` (`mycashback_voided_at: null`). Voided halves never appear in details, return, approve, paid, or paged lists.
- Why: Voided companions still look like live money without the filter. Guardrail candidate: shared test helper / lint for withdrawal-companion queries missing the live-companion filter.
- Source: #4810, #4852, #4807, #4882, #4891 (for #4809)

### 2026-10-31 — Add satang once at line level
- Lesson: Convert or add satang once per line; do not re-add satang after a field has already been summed in minor units.
- Why: Double satang scaling inflates totals after aggregation.
- Source: #4859

## CI

### 2026-11-01 — Claim a card before a second PR
- Lesson: Before starting a card, stop if an open PR says `Part of #n` or a `claimed:` label exists; do not stack another PR on an open PR for the same card.
- Why: Parallel sessions opened duplicate PRs for one card (including #5017 after #5005 on #3885, and #5011 after #4993 on #3668).
- Source: #5017, #5011; see [card-claim-lock](../../knowledge/practice/card-claim-lock.md)

### 2026-10-31 — Images Depot scan can fail while DevSecOps is green
- Lesson: Treat a red `Images (Depot → GHCR) / Candidate · scan · promote digest` as possibly Trivy fresh-DB / ignore-expiry noise before rewriting product code; check `.trivyignore.yaml` and the Images workflow note.
- Why: Images warms a fresh DB every run; DevSecOps can restore a same-day cache and miss a brand-new advisory. Fail-closed on purpose — do not “fix” with `continue-on-error`.
- Source: #4879; see [ci-workflows](../../knowledge/delivery/ci-workflows.md), [security-baseline](../../knowledge/practice/security-baseline.md)

### 2026-10-31 — Run npm ci before push on Cloud snapshots
- Lesson: Always `npm ci` at the start of a Cloud lane so knip and lockfile tools match CI (snapshot knip can false-fail `@svgr/webpack`).
- Why: Pre-built VM snapshots drift from the lockfile; pre-push knip then fails for the wrong reason.
- Source: #4881; W44 lanes brief

### 2026-10-31 — Closing keywords: say Part of, not Do not close
- Lesson: Write `Part of #N` (or omit closing language). Never write `Do not close #N` — GitHub still parses it as a closer. Before marking a PR ready, `gh pr view --json closingIssuesReferences` must be `[]` unless closing is intentional.
- Why: #4882 auto-closed #4809 from negated closing prose.
- Source: #4882

### 2026-10-31 — Gradle heap via gradle.properties, not ORG_GRADLE_PROJECT_
- Lesson: On Depot, raise daemon heap in `~/.gradle/gradle.properties`. `ORG_GRADLE_PROJECT_org.gradle.jvmargs` does not raise daemon heap. On EAS, pass heap through platform `GRADLE_OPTS`.
- Why: The `ORG_GRADLE_PROJECT_*` env form is a project property, not daemon JVM args — OOM persists while looking "configured".
- Source: #4788

## testing

### 2026-10-31 — RED must fail the intended behaviour
- Lesson: Prove the new test fails for the missing behaviour on main (or a mutant), not for missing deps, syntax, or unrelated breakage — then make it green.
- Why: False-red tests ship as theatre and hide real regressions.
- Source: #938; see [lock-in-loop](../../knowledge/practice/lock-in-loop.md), CLAUDE.md §7

### 2026-10-31 — Mongo session fakes only rerun labelled MongoError
- Lesson: Test fakes must follow the real driver: a Mongo session fake reruns only errors labelled `MongoError`; pin that with a mutation-check test.
- Why: Rerunning every throw hides real non-Mongo failures and green-washes retry logic.
- Source: #4753, #4849, #4805

### 2026-10-31 — E2E writers only on loopback throwaway Mongo
- Lesson: Specs that write may use only loopback `QA_LOCAL_MONGO_URI` against a throwaway DB — never the API process `MONGO_URI`.
- Why: Writing through the shared API URI can mutate preview/staging/production-shaped data from a "test".
- Source: #4805

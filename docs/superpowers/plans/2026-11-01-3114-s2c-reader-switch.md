# Plan: #3114 S2c — read `payout_records`, give Payout & Point cash its own wallet line

Date: 2026-11-01. Status: **prepared, not implemented.** Plan-only PR: no
runtime money-path change. Touches no `apps/api/src/withdraw/*` code in this
slice. Part of #3114.

## TL;DR

- **S1, S2a, S2b are on main.** Add conversion is frozen; `payout_records`
  exists and is filled by a founder-run sync; new payouts can dual-write behind
  `PAYOUT_RECORD_DUAL_WRITE_ENABLED` (ships **off**).
- **Nothing reads `payout_records` yet.** That is S2c. S2c also gives Payout &
  Point cash its own wallet line so it stops looking like an Involve order.
- **Do not build S2c until the founder dry-run is shared.** Comment on #3114
  (30 Oct): look at the dry-run report first, then decide whether wallet credits
  with no reward kind count as Payout & Point cash (decision 2 / item 18).
- **This PR is the written plan only.** Implementation waits on that report and
  decision; code lands in a later PR that stays ready-for-review (no merge from
  agents) because it is ledger/money-adjacent.

## Done on main (do not redo)

| Slice | PR / SHA | What landed |
| --- | --- | --- |
| S1 freeze Add conversion | #3802 / #4105 lineage | `POST /admin/add-conversion` → 410; admin entry points removed |
| Compensation names its order | #4105 (`6bc85a068`) | Grant check + `order_compensated` hold; Involve-only today |
| S2a `payout_records` + sync | #4530 (`deee6096b`) | Collection + dry-run/apply sync; nothing reads it |
| S2b dual-write (off) | #4633 (`35ddb4c33`) | Writers record after money write; index gate; switch off |
| S2b L1 type guard | #4662 (`cc142601b`) | `recordPayoutAfterWrite` accepts only forced `dry-run` |

Canonical switch text:
[`knowledge/delivery/kill-switches.md`](../../../knowledge/delivery/kill-switches.md)
(`PAYOUT_RECORD_DUAL_WRITE_ENABLED`). Mapping and sync live under
`apps/api/src/withdraw/payout-record*.ts` and
`apps/api/scripts/sync-payout-records.ts`.

## Founder gates (block implementation)

Run in order. Nothing in S2c starts until step 1’s report is shared and step 2
is answered.

1. **Dry run (read-only):**
   `npm run sync:payout-records -w gogocash-api`
   Share the printed report (parity, skippedCountableRows, conflicts,
   quarantined, `no_reward_kind` counts). Writes nothing.
2. **Decision 2:** Do wallet credits **without** a reward kind count as Payout &
   Point cash? Today they are counted in the sync report and balance paths but
   are **not** recorded (`no_reward_kind`). Note they include partner-reversal
   restore credits.
3. **Only after a shared dry run and decision 2:** apply once with
   `--apply --confirm-target=<hosts>/<database>`, then a fresh dry run must
   print `parity: equal`.
4. **Dual-write rollout (existing S2b ops):**
   `PAYOUT_RECORD_DUAL_WRITE_ENABLED=dry-run` on `gogocash-api` and
   `gogocash-worker` for a day, then `1`. Off by default until then.

## Goal of S2c

Once records exist and match sources:

1. **Reader switch:** selected admin/API surfaces that today treat synthetic
   `reward_conversion_quest` / referral bonus conversions as Involve-shaped
   orders instead read `payout_records` (or a thin facade over it) for Payout &
   Point cash and referral bonus totals and lists.
2. **Own wallet line:** member-facing and admin wallet/activity lines for those
   grants show as their own payout line (reward / compensation / referral
   bonus), not as partner orders. Exact decimals and status follow the record.
3. **Fail closed / expand → switch → contract:** keep dual-write and source
   writers; add readers behind an explicit, default-off switch (name TBD in the
   implementing PR; recommend
   `PAYOUT_RECORD_READER_ENABLED` with the same `unset|dry-run|1` shape as
   dual-write). No delete of source rows in S2c.

Out of scope for S2c (later slices on #3114):

- S2d — public contract + admin mocks for payout records (can draft in parallel
  once decision 2 is known; land after or with the reader, not before the
  shape is stable).
- S3 — partner approved vs paid + payment date on each order (after #3107).
- S4 — Involve monthly payment report import (needs sample file).
- S5 — weekly Monday partner-paid vs member-paid report (needs S3+S4).
- S6 — Payout & Point admin page (needs screen design).
- Accountant approval path (#3113).

## Recommended implementation order (when unblocked)

### A. Pre-flight hardening (from #4662 review LOWs) — small, withdraw-adjacent

Land in the **same implementing PR as S2c** or a tiny preceding PR; still
money-adjacent → ready PR only, no agent merge.

1. Brand `apply` so only `resolvePayoutRecordDualWrite` can produce it;
   `recordPayoutSource` accepts that brand, not a bare `'apply'` string.
2. Optional runtime guard: if a caller somehow passes apply without going
   through the resolver, re-check the index gate (or refuse).
3. Fix the overstated spec title at
   `payout-record-dual-write.spec.ts` (~line 555) so it matches the L1
   assertion (forced apply refused by the type).

**Acceptance**

- [ ] Typecheck fails if a caller passes bare `'apply'` into
      `recordPayoutAfterWrite` or an unbranded apply into `recordPayoutSource`.
- [ ] Spec title matches the assertion; existing dual-write suites stay green.
- [ ] No change to money amounts, balances, or switch defaults.

### B. Reader module (new) — prefer outside hot withdraw grant paths

Add a read helper that loads payout records by member / date / type. Keep grant
writers in place. Prefer a dedicated module that **imports** the existing
mapping types from `payout-record.ts` rather than growing `withdraw.service.ts`
further. Avoid drive-by edits to protected withdraw grant/approve flows unless
a call site must switch.

Surfaces to inventory in the implementing PR (verify with tests; list may grow):

- Admin Create Reward / reward history views that still key off
  `reward_conversion_quest` conversions.
- Member or admin wallet/activity lines that treat synthetic payout conversions
  as Involve orders.
- Any total that feeds “orders only from partners” or future weekly check
  scaffolding (read-only; S5 still waits on S3/S4).

**Acceptance**

- [ ] With the reader switch **off**, every listed surface matches today’s
      behaviour (golden / snapshot tests on main fixtures).
- [ ] With the reader switch at `1` (and sync parity `equal` in the test DB),
      Payout & Point cash and referral bonus rows come from `payout_records`
      with the same amount, currency, member, status, and occurred_at as the
      source the sync would map.
- [ ] Involve/partner order lists and partner-paid totals **exclude** those
      synthetic payout rows when the reader is on.
- [ ] Logs carry ids only (no amounts, names, or raw errors), matching S2b.
- [ ] No writes to `conversions` or `walletadjustments` from the reader path.
- [ ] `npm test` / typecheck / lint for touched packages green; money review
      required before human merge.

### C. Own wallet line presentation

Reuse the reward-row shapes in `apps/api/src/admin/rewards/reward-record.ts`
where they already distinguish reward vs partner-reversal lines. S2c should
point those displays at `payout_records` when the reader is on, instead of
re-deriving from Involve-shaped conversions.

**Acceptance**

- [ ] A create-reward / compensation / referral bonus credit shows as its own
      line kind, not as a partner shop order, when the reader is on.
- [ ] Quest rank prizes remain distinguishable (`quest_rank_prize` kind).
- [ ] Partner-reversal restore/take-back lines stay non-reward (decision 2 may
      clarify whether bare wallet credits join `payout_records` later).

### D. S2d contract (follow-on, can draft after decision 2)

Add a contracts package type for a payout record (fields aligned with
`PayoutRecordDraft` + status/timestamps) and admin mock fixtures. No admin UI
page until S6 design exists. Cash-flow feed (BE-06) waits on S2d + S2c + S3 +
S4 + decision 2 per #3114 comment (30 Oct).

**Acceptance**

- [ ] Contract fields match recorded documents; mock round-trips in admin tests.
- [ ] No production reader forced on by the contract PR alone.

## Explicit non-goals for this plan PR

- No `npm run sync:payout-records -- --apply` against any shared database.
- No change to `PAYOUT_RECORD_DUAL_WRITE_ENABLED` defaults.
- No edits under `apps/api/src/withdraw/*` in this PR.
- No weekly report numbers (would be wrong until S3/S4).
- No Payout & Point page UI (S6).
- No merge by agents; implementing PR stays ready for human review.

## Resume here

1. Founder: run the dry-run command above; paste/share the report on #3114.
2. Founder: answer decision 2 (wallet credits with no reward kind).
3. Implementing agent: A → B → C behind a default-off reader switch; open a
   ready PR with `Part of #3114`; wait for CI + money review; **do not merge**.
4. Afterwards: S2d contract, then S3–S6 as their blockers clear.

## Related

- #3114 (parent)
- #3113 (accountant approval)
- #3107 (partner payment status — S3 dependency)
- #3101 (referral)
- Kill switch runbook: `knowledge/delivery/kill-switches.md`

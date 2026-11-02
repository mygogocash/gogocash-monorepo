# Plan: #3114 S2c: read `payout_records`, give Payout & Point cash its own wallet line

Date: 2026-11-01. Status: **prepared, not implemented.** Plan-only PR: no
runtime money-path change. Touches no `apps/api/src/withdraw/*` code in this
slice. Part of #3114.

## TL;DR

- **S1, S2a, S2b are on main.** Add conversion is frozen; `payout_records` can
  be filled by a founder-run sync (not yet run); new payouts can dual-write
  behind `PAYOUT_RECORD_DUAL_WRITE_ENABLED` (ships **off**).
- **Nothing reads `payout_records` yet.** That is S2c. The member app, the admin
  redesign, the admin list-check and the dashboard already label or exclude
  these rows, so S2c targets the real defects: Create Reward writes
  `source: 'involve'`, so reads keyed on the partner source count reward grants
  as partner orders; and a Create Reward conversion reads "GoGoQuest prize" to
  the member.
- **Do not build S2c until the founder dry-run is shared.** Comment on #3114
  (30 Oct): look at the dry-run report first, then decide whether wallet credits
  with no reward kind count as Payout & Point cash (decision 2 / item 18).
- **This PR is the written plan only.** Implementation waits on that report and
  decision. Code lands in a later PR that opens as a Draft
  (`gh pr create --draft`), is marked ready only after the fresh money review
  passes, and is merged by the founder (no merge from agents), because it is
  ledger/money-adjacent.

## Done on main (do not redo)

| Slice | PR / SHA | What landed |
| --- | --- | --- |
| S1 freeze Add conversion | #3802 (`5cbcf1b50`) | `POST /admin/add-conversion` → 410; admin entry points removed |
| Compensation names its order | #4105 (`6bc85a068`) | Grant check + `order_compensated` hold; Involve-only today |
| S2a `payout_records` + sync | #4530 (`deee6096b`) | Collection + dry-run/apply sync; nothing reads it |
| S2b dual-write (off) | #4633 (`35ddb4c33`) | Create Reward and admin wallet credits record in the same transaction; the other writers record after the money write; index gate; switch off |
| S2b L1 type guard | #4662 (`cc142601b`) | `recordPayoutAfterWrite` accepts only forced `dry-run` |

Canonical switch text:
[`knowledge/delivery/kill-switches.md`](../../../knowledge/delivery/kill-switches.md)
(`PAYOUT_RECORD_DUAL_WRITE_ENABLED`). Mapping and sync live under
`apps/api/src/withdraw/payout-record*.ts` and
`apps/api/scripts/sync-payout-records.ts`.

## Founder gates (steps 1-2 and the file-list go block the build; steps 3-4 and task E block the flip)

Run in order. Nothing in S2c is built until step 1's report is shared (with the
`target` line removed), step 2 is answered, and the file-list go below is
recorded. Steps 3-4 and task E gate the production flip. The founder, or a
person the founder names on #3114, runs steps 3-4 and E's env changes. Agents do
not. Any report posted anywhere (issue, PR, Linear, chat) has the `target` line
removed, including dry runs after an apply.

1. **Dry run (read-only):**
   `npm run sync:payout-records -w gogocash-api`
   Share the printed report (parity, skippedCountable, plan.conflicts,
   quarantined, `no_reward_kind` counts) with the `target` line removed. The
   `target` line names the production MongoDB hosts and database, and #3114 is
   mirrored to Linear (GGC-766). Writes nothing.
2. **Decision 2:** Do wallet credits **without** a reward kind count as Payout &
   Point cash? Today they are counted in the sync report and balance paths but
   are **not** recorded (`no_reward_kind`). Note they include partner-reversal
   restore credits.
   - **If yes:** `payoutRecordFromWalletAdjustment` (`payout-record.ts:227-235`)
     changes to record them. That function is founder-locked and not on the
     file list, so it needs a new founder go. A yes would count credits from each
     writer below, and each one needs dual-write coverage: the admin credit path
     (`apps/api/src/admin/wallets/wallet-adjustment-command.ts`); the referral
     bonus restore credits written by `apps/api/src/point/referral-bonus-clawback.ts:281-287`
     (founder-locked; a `credit` with `partner_reversal` and no reward kind); and
     any other writer of a wallet credit that a code search finds. A yes also needs
     a rule for partner-reversal restore credits, and a new dry run and apply after
     that change.
   - **If no:** wallet credits with no reward kind stay unrecorded
     (`no_reward_kind`), and `payoutRecordFromWalletAdjustment` does not change.
     The reader serves them from the source path, as today.
3. **Only after a shared dry run, decision 2, and E's go:** apply with
   `npm run sync:payout-records -w gogocash-api -- --apply --confirm-target=<hosts>/<database>`,
   then a fresh dry run must print `parity: equal`. Apply again after the
   dual-write reaches `1` (step 4), because payouts paid in between stay
   unrecorded until another sync.
4. **Dual-write rollout (existing S2b ops):**
   `PAYOUT_RECORD_DUAL_WRITE_ENABLED=dry-run` on `gogocash-api` and
   `gogocash-worker` for a day, then `1`. Off by default until then.

**File-list go (build gate):** the founder's "go on this file list" is recorded
on #3114 for the locked files and functions listed under A, B and C. The
`**/withdraw/**`, `apps/api/src/admin/wallets/**` and `apps/api/src/admin/rewards/**`
globs are `founderLocked` in `scripts/risk-tier.config.json`. A locked file not
on the list needs a new founder go.

## Goal of S2c

Once records exist and match sources:

1. **Reader switch:** the surfaces that key off the partner source read
   `payout_records` (or a thin facade over it) for Payout & Point cash and
   referral bonus totals and lists. Create Reward writes `source: 'involve'`
   (`withdraw.service.ts:7345`), so reads keyed on that source count reward
   grants as partner orders. Surfaces that already label or exclude these rows
   keep their labels; their data source switches (see the classified inventory in
   task B).
2. **Own wallet line:** member-facing and admin wallet/activity lines for those
   grants show as their own payout line (reward / compensation / referral
   bonus), not as partner orders. A Create Reward conversion stops reading
   "GoGoQuest prize" to the member. Status follows the record; amounts are
   shown cut to 2 decimals.
3. **Fail closed / expand → switch → contract:** keep dual-write and source
   writers; add readers behind an explicit, default-off switch (name TBD in the
   implementing PR; recommend `PAYOUT_RECORD_READER_ENABLED` with the same
   `unset|dry-run|1` shape as dual-write). `dry-run` serves the source path and
   logs mismatches with ids only. No delete of source rows in S2c.

Out of scope for S2c (later slices on #3114):

- S2d: public contract + admin mocks for payout records (can draft in parallel
  once decision 2 is known; land after or with the reader, not before the
  shape is stable).
- S3: partner approved vs paid + payment date on each order.
- S4: Involve monthly payment report import (needs sample file).
- S5: weekly Monday partner-paid vs member-paid report (needs S3+S4).
- S6: Payout & Point admin page (needs screen design).

## Recommended implementation order (when unblocked)

Build order: A, then B and C behind a default-off reader switch. E is the
production flip and is gated separately.

### A. Pre-flight hardening (from #4662 review LOWs), founder-locked

Founder-locked: task A waits for the same gates as B and C (steps 1-2 and the
file-list go). Land it in the **same implementing PR as S2c** or a tiny
preceding PR. It is still money-adjacent, so open it as a Draft
(`gh pr create --draft`), mark it ready only after the fresh money review
passes, and leave the merge to the founder.

1. Brand `apply` so only `resolvePayoutRecordDualWrite` can produce it;
   `recordPayoutSource` accepts that brand, not a bare `'apply'` string.
2. Optional runtime guard: if a caller somehow passes apply without going
   through the resolver, re-check the index gate (or refuse).
3. Fix the overstated spec title at
   `payout-record-dual-write.spec.ts` (~line 555) so it matches the L1
   assertion (forced apply refused by the type).

**Founder-locked files and functions (A):**

- `apps/api/src/withdraw/payout-record-dual-write.ts` (step 1 branding).
- Create Reward grant in `apps/api/src/withdraw/withdraw.service.ts`
  (`withdraw.service.ts:7476`), a money transaction that passes the literal `mode: 'apply'`.
- Admin wallet adjustment in `apps/api/src/admin/wallets/wallet-adjustment-command.ts`
  (`wallet-adjustment-command.ts:198`), a money transaction that passes the literal `mode: 'apply'`.
- `apps/api/src/withdraw/payout-record-dual-write.spec.ts` (step 3 title fix; covered by the `**/withdraw/**` glob).

**Acceptance**

- [ ] Typecheck fails if a caller passes bare `'apply'` into `recordPayoutAfterWrite` or an unbranded apply into `recordPayoutSource`.
- [ ] Spec title matches the assertion; existing dual-write suites stay green.
- [ ] No change to money amounts, balances, or switch defaults.

### B. Reader module (new): prefer outside hot withdraw grant paths

Add a read helper that loads payout records by member / date / type. Keep grant
writers in place. Prefer a dedicated module that **imports** the existing
mapping types from `payout-record.ts` rather than growing `withdraw.service.ts`
further. Avoid drive-by edits to protected withdraw grant/approve flows; a
locked file not on the list needs a new founder go.

**Founder-locked files and functions (B and C):**

- `listCheckWithdrawNew` in `apps/api/src/withdraw/withdraw.service.ts`
  (`withdraw.service.ts:2401`), and the routes `POST /withdraw/list-check` and
  `POST /withdraw/list-check-admin/:userId` (`apps/api/src/withdraw/withdraw.controller.ts:271,293`).
- `reward-record.ts` and `rewards.service.ts` under `apps/api/src/admin/rewards/` (`apps/api/src/admin/rewards/**` is founder-locked).
- `apps/api/src/admin/rewards/rewards-summary.ts` (the summary totals, #4677).
- The referral bonus read surfaces, matched by `**/*referral*` and `apps/api/src/point/**`:
  `apps/api/src/point/referral-bonus-launch.ts`, `-period-days.ts`, `-state.ts`
  and `-watch.ts`, `apps/api/src/admin/referrals/referrals.service.ts`
  (referral insights and the payout ledger, #4361), and
  `apps/api/src/ops-alert/referral-bonus-pending-digest.service.ts`.
- Not on this list: the referral bonus money writers (`referral-bonus-hook.ts`,
  `-settle.ts`, `-clawback.ts`, `-writer.ts`) and `-sweep.ts`, which plans the
  nightly settlement. Any change to one of them, decision 2's "yes" branch
  included, needs a new founder go.
- The new reader module, if it lands under `apps/api/src/withdraw/` (the
  `**/withdraw/**` glob).
- The member app's `apps/app/src/api/walletTransactions.ts` (gated by this list;
  no `founderLocked` rule matches it).
- `apps/api/src/withdraw/member-withdraw.contract.spec.ts` (pins the member wallet line).

**Coverage gap.** Some rows never reach `payout_records`, and parity `equal`
ignores them by design: held (quarantined) payouts, turned-down rows that fail
mapping, and `no_member` rows. `payout-record-sync.ts:177-183` keeps held rows
out of both sides, and `payout-record-sync.ts:215-233` has rejected or
`no_member` skips that do not block parity. Today a held row shows as pending or
on hold (`member-conversion-status.ts:64-77`). With the reader on, these rows
stay visible and are served from the source.

**Classified inventory.** The implementing PR verifies each row with tests; the list may grow.

- Count: on main, 66 non-test files read minted payouts (`git grep` on
  `origin/main` for the payout names and predicates, without specs or test
  support; 67 with one e2e spec). API source 50: withdraw 13, admin 9, point 6,
  involve 4, ops-alert 4, quest engines 6, tasks 3, common 3, sponsor 1, offer 1.
  API scripts 6, admin app 8, member app 1, contracts 1.
- (1) Display surfaces to switch:
  - member and admin list-check (the routes above) and `apps/admin/src/redesign/member/memberWallet.ts`;
  - member activity, reward history and summary, and the admin Create Reward and reward history views that still key off `reward_conversion_quest` conversions;
  - the #4292 universal search compensations;
  - totals that feed "orders only from partners" or the future weekly check scaffolding (read-only; S5 still waits on S3/S4).
- (2) Purchase-pipeline exclusions that stay as they are (each file listed in the implementing PR).
- (3) Money totals that must not change: the balance criteria below.

**Contract, app and release.** These changes are part of S2c, not S2d.

- List-check contract change: `POST /withdraw/list-check` and
  `POST /withdraw/list-check-admin/:userId` change their response shape when the
  reader is on. The member wallet line is pinned by
  `apps/api/src/withdraw/member-withdraw.contract.spec.ts`.
- App change: `apps/app/src/api/walletTransactions.ts` shows the new payout
  lines. It ships by app release or OTA.
- OTA and old-build behaviour: not yet specified. The implementing PR must state
  what an older build shows when the reader is on, and that plan must exist
  before the flip.
- Create Reward has two shapes behind `REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED`
  (#3483, `knowledge/delivery/kill-switches.md` line 48). The inventory and the
  golden tests cover both shapes.

**Acceptance**

- [ ] With the reader switch **off**, every listed surface matches today's behaviour (golden / snapshot tests on main fixtures).
- [ ] With the reader switch at `1` (and sync parity `equal` in the test DB), Payout & Point cash and referral bonus rows come from `payout_records` with the same amount, currency, member, status words, and occurred_at as today's output with the reader off. Every field compares after the record's own normalisation, on both sides:
  amounts after `cutMoney2`; status as `canonicalConversionStatus(x) || 'unknown'`
  (the admin route's status buckets already key on it, `withdraw.service.ts:2697`);
  currency trimmed and upper-cased; the date by the record's rule
  (`datetime_conversion` when it is a Date, else `createdAt`). The admin row shows
  the record's canonical status word, so a legacy row stored as `paid` reads
  `approved`, the bucket it is already counted in. On `list-check` the member word
  is `memberConversionStatusWord` (`member-conversion-status.ts`) applied to the
  record status plus the row's hold and paid-only facts. A payout with no stored
  status is served from the source. Do not compare on the sync mapping. A
  member's balance and status totals stay computed from the source: for a payout
  stored with more than 2 decimals, the cut lines may sum below the total, and
  S2c does not change those totals. The golden fixtures include a legacy minted
  payout stored as `paid`.
- [ ] Involve/partner order lists and partner-paid reports (what partners paid GoGoCash) **exclude** those synthetic payout rows when the reader is on. This never touches a member's status totals or withdrawable balance: those keep the payout rows exactly as today (next criterion).
- [ ] Balances are identical with the reader on and off: `checkWithdraw` netAmountTHB, Available, and every status total of `list-check` and `list-check-admin` are identical per member, on fixtures.
- [ ] Payout lines are display only: they never enter or leave the balance arithmetic.
- [ ] Every amount the reader sums or returns goes through `cutMoney2` / `sumMoneyLines` (`apps/api/src/withdraw/cut-money.ts`, `@gogocash/contracts`): never rounded, never `toFixed` on an uncut amount (the house display is
`cutMoney2(x).toFixed(2)`). `exactAmount` in `payout-record.ts` stores `String(double)` as Decimal128, so float dust or a legacy amount with more than 2 decimals can become the record's "exact" amount.
- [ ] List-check golden tests cover held, turned-down unmappable and `no_member` payouts. Each stays visible and is served from the source with the reader on.
- [ ] The reader uses a record only when it exists and is not `quarantined`; any other payout is served from the source.
- [ ] The member route reads only the signed-in member's records.
- [ ] Each admin surface resolves scope from the request (no head-office default) and filters by the member's market through a `user_id` join, because `payout_records` has no market field (`apps/api/src/withdraw/schemas/payout-record.schema.ts`). See `marketScopeFilter` and `AdminCountrySet` (`apps/api/src/admin/rewards/rewards-summary.ts`) and `assertInScope` (`apps/api/src/admin/member-activity/member-activity.service.ts`).
- [ ] Tests cover head office, country, and a region with and without the market, plus a dropped-request mutant and a pin on the `user_id` projection. This is the trap that fresh reviews found on 30 Oct (#4677 and #4691): a dropped `user_id` projection or request folds every market into one.
- [ ] Logs carry ids only (no amounts, names, or raw errors), matching S2b.
- [ ] No writes to `conversions` or `walletadjustments` from the reader path.
- [ ] The reader builds no index; the schema keeps `autoIndex: false`.
- [ ] The new switch has a row in `knowledge/delivery/kill-switches.md` (checked by `apps/api/src/audit/kill-switch-inventory.spec.ts`) and a blank line in `.env.example`, pinned the way S2b pins its line (`payout-record-dual-write.spec.ts:574-584`). The row says to turn the reader off before the dual-write is turned off.
- [ ] `npm test` / typecheck / lint for touched packages green; money review required before the founder merges.

### C. Own wallet line presentation

Reuse the reward-row shapes in `apps/api/src/admin/rewards/reward-record.ts`
where they already distinguish reward vs partner-reversal lines. S2c should
point those displays at `payout_records` when the reader is on, instead of
re-deriving from Involve-shaped conversions.

Founder-locked files and functions: the same list as B.

**Acceptance**

- [ ] A create-reward / compensation / referral bonus credit shows as its own line kind, not as a partner shop order, when the reader is on.
- [ ] Quest rank prizes remain distinguishable (`quest_rank_prize` kind).
- [ ] Partner-reversal restore/take-back lines stay non-reward, unless decision 2's rule for restore credits says otherwise.
- [ ] Every amount a line shows goes through `cutMoney2`, the same cut as B: never rounded, never `toFixed` on an uncut amount. Cut lines may sum below a total for a payout stored with more than 2 decimals; a member's balance and status totals stay computed from the source (B), and S2c does not change them.
- [ ] Payout lines are display only and do not change the balance arithmetic (see B).

### E. Production reader flip (founder go)

Task E gates the production flip. Steps 3-4 above are part of it.

**Acceptance**

- [ ] The founder's go is recorded on #3114 before any environment change. The go also records N (the number of days of reader `dry-run` below) and the old-build and OTA plan from B (Contract, app and release), which must exist before the flip.
- [ ] The reader's final env name is recorded in the go. The Goal of S2c, item 3, leaves the name TBD; E uses `PAYOUT_RECORD_READER_ENABLED`, the recommended name.
- [ ] Within 24 h before the flip: dual-write is `1` on `gogocash-api` and `gogocash-worker`; then a fresh `--apply` (`npm run sync:payout-records -w gogocash-api -- --apply --confirm-target=<hosts>/<database>`); then a dry run reading `parity: equal`, `skippedCountable: 0` (an empty `skippedCountableRows`), `plan.conflicts: 0`.
- [ ] Reader `dry-run` (`PAYOUT_RECORD_READER_ENABLED=dry-run` on `gogocash-api` and `gogocash-worker`) starts only after step 3's apply and the dual-write at `1`. It serves the source path and logs mismatches with ids only. Its compare normalises every field as B says (amounts after `cutMoney2`, status as `canonicalConversionStatus(x) || 'unknown'`, currency, date), and checks each route against what it will serve (the record's canonical status word on `list-check-admin`, `memberConversionStatusWord` on `list-check`). Payouts served from the source (no record, `quarantined`, or the coverage gap) are not mismatches; before the second apply, only stale records can mismatch. The payouts whose cut lines may sum below the total are logged as their own event, so the mismatch count stays exact; a member's balance and status totals do not change. It runs for N days with 0 mismatches. Only then is the reader set to `1`.
- [ ] While `resolvePayoutRecordDualWrite` does not return `apply`, the reader serves the source path. Key on the resolver, not the raw env value: a `1` without the origin index writes nothing (`payout-record-dual-write.ts:136-137`). The new runbook row (B) says to turn the reader off before the dual-write is turned off.
- [ ] While the reader is at `1`, a scheduled apply runs and its report is the alert (`parity` not `equal`, or `plan.conflicts` above 0), or an alert fires on each of `payout_record_dual_write_failed`, `payout_record_dual_write_conflict` and `payout_record_dual_write_skipped`. The founder, or the person the founder names, sets it up with `--confirm-target`; agents do not. A failed after-write can leave a record missing, or a status unmoved, until the next apply.
- [ ] Rollback: unset `PAYOUT_RECORD_READER_ENABLED` on both services (`gogocash-api` and `gogocash-worker`); no data repair is needed.

## Follow-on (not S2c)

### D. S2d contract (can draft after decision 2)

Add a contracts package type for a payout record (fields aligned with
`PayoutRecordDraft` + status/timestamps) and admin mock fixtures. No admin UI
page until S6 design exists. Cash-flow feed (BE-06) waits on S2d + S2c + S3 +
S4 + decision 2 per #3114 comment (30 Oct). The S2d PR opens as a Draft
(`gh pr create --draft`).

**Acceptance**

- [ ] Contract fields match recorded documents; mock round-trips in admin tests.
- [ ] No production reader forced on by the contract PR alone.

## Explicit non-goals for this plan PR

- No `npm run sync:payout-records -w gogocash-api -- --apply` against any shared database.
- No change to `PAYOUT_RECORD_DUAL_WRITE_ENABLED` defaults.
- No edits under `apps/api/src/withdraw/*` in this PR.
- No weekly report numbers (would be wrong until S3/S4).
- No Payout & Point page UI (S6).
- No merge by agents. The implementing PR opens as a Draft, and the founder merges it after the fresh money review passes.

## Resume here

1. Founder: run the dry-run command above; share the report on #3114 with the `target` line removed.
2. Founder: answer decision 2 (wallet credits with no reward kind).
3. Founder: record "go on this file list" on #3114 for the locked files and functions under A, B and C.
4. Implementing agent: A → B → C behind a default-off reader switch; open the PR as a Draft (`gh pr create --draft`) with `Part of #3114`; mark it ready only after CI and the fresh money review pass; **do not merge**. The founder merges.
5. Production flip: task E, with steps 3-4, only after the founder's go is recorded on #3114. The founder, or a person the founder names, runs it; agents do not.
6. Afterwards: S2d contract (follow-on), then S3 to S6 as their blockers clear.

## Related

- #3114 (parent)
- #3113 (accountant approval; closed 1 Nov, completed)
- #3107 (partner payment status; closed 28 Oct, completed)
- #3101 (referral)
- Kill switch runbook: `knowledge/delivery/kill-switches.md`

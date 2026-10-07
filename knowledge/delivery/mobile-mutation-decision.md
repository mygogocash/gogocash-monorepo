---
type: Policy
title: Decision brief — may an admin write from a phone?
description: Historical 2026-08-09 phone-write policy. Expo admin is deleted; Next.js admin is the only admin. Parallel-run and web-admin decommission from this brief do not apply.
tags: [audience:internal, delivery, admin]
timestamp: 2026-10-07T00:00:00Z
---

# Decision brief — may an admin write from a phone?

> **2026-10-07:** the Expo admin client is deleted. Next.js `apps/admin` is
> the only admin. Phone-write parity, parallel-run, and Next.js decommission
> from this brief do not apply. The 2026-08-09 policy below is historical.

> **DECIDED 2026-08-09: yes, both classes.** The founder chose "yes, both" over
> the split this brief recommended, after the tradeoffs below were stated. That
> is policy authorization to build and validate the workflows; it is not parity,
> parallel-run acceptance, or permission to delete the Next.js admin.
>
> **What that authorises:** ledger-moving writes from a phone, including
> `/withdraw/[id]` approve/reject cashback and manual mark-paid, and
> points/reward minting. The safeguards below are no longer optional extras —
> see "Because the answer was yes, both".

## Current execution verdict — issue #1652 review

`canDecommissionWebAdmin()` currently returns **false**. The enumerated registry
contains 55 product routes: 51 are parity-ready and four remain blocked:
`/quest/create`, `/quest/[questId]/edit`, `/points`, and `/withdraw/[id]`.
In addition, every money-path route needs a committed parallel-run approval and
`PARALLEL_RUN_APPROVALS` is empty.

The root layout now applies `MigrationGate` to direct navigation, deep links,
and dynamic routes. It derives registry patterns from Expo Router segments and
renders `WebFallbackScreen` for a blocked or unapproved screen; the existence of
a native route file cannot bypass the gate.

The policy question below was one blocker in the admin → Expo migration. It was
never the only technical or acceptance gate.

**I have been framing this as one yes/no question. That framing is wrong, and it
is probably why it has not been answered.** The 12 split into two classes with
genuinely different risk, and a split answer is available.

## The two classes

### Catalogue (7) — wrong write shows customers the wrong thing

`/brands/create-brand` · `/brands/pending/[id]` · `/banner` ·
`/banner/all-brand-page` · `/banner/modal-popups` · `/quest/create` ·
`/quest/[questId]/edit`

A mistake here publishes a bad banner, approves an offer that should not be
live, or breaks a quest. **Visible, embarrassing, and reversible by another
edit.** No ledger moves.

Two carry a sharper edge worth knowing before answering:

- `/brands/pending/[id]` calls `POST /admin/offer/:id/{approve,reject}`. There
  is no undo in the UI — approval is what puts an offer in front of customers.
- `/banner/modal-popups` saves through `saveAdminAppOpenPopups`, a **replace-set**
  write: it rewrites the whole popup set in one call. A stale or partial save
  deletes popups rather than editing one. This is the single riskiest catalogue
  screen and the one most improved by a confirm step.

### Money path (5) — wrong write moves real balances

`/conversion/add` · `/points` · `/reward` · `/fee` · `/withdraw/[id]`

These do not display value, they **mint** it. `/withdraw/[id]` is the sharpest:
its core is approve/reject cashback, manual mark-paid, and profile edits, and
approving credits a customer wallet.

A mistake here is a ledger entry, and reversing it is an operations task, not
another edit.

## The three answers, concretely

| Answer                                   | Policy effect                         | What you accept                                                      |
| ---------------------------------------- | ------------------------------------- | -------------------------------------------------------------------- |
| **Yes, both**                            | Allows parity and acceptance work     | Payout approval from a phone                                         |
| **Split — catalogue yes, money path no** | Keeps money paths permanently on web  | Catalogue edits from a phone; money path stays web-only, permanently |
| **No, neither**                          | Keeps every mutation on the web admin | Native admin is a read-only companion; web admin is permanent        |

**"Never completes" is not a failure state.** Phase 5 is _delete the Next.js
admin_. If the money path stays web-only by policy, that deletion was never
going to happen and the plan should say so rather than leaving a phase open
forever. Either of the bottom two answers is a legitimate end state — they just
need to be chosen, because right now the migration is stalled by an unanswered
question rather than by an answer.

## Because the answer was "yes, both"

The recommendation below was **not** taken, which is the founder's call to make
and was made with the money-path risk stated. Two safeguards were conditional on
a split; with the wider answer they are now required, not suggested:

1. **Confirmation before every write, showing what will change.** Not a generic
   "are you sure" — the specific effect, because a phone is used while walking
   and distracted. Mandatory on the money path.
2. **Tracked refresh chains.** Native sessions are now always reuse-tracked;
   `ADMIN_REFRESH_REUSE_DETECTION_ENABLED=true` remains the staged web control.
   A device that can move balances cannot have an untracked replay window.

And two more that only matter under "yes, both":

3. **No optimistic updates on money-path writes.** Show the server's answer.
   An optimistic balance that later reverts is a number an operator already
   acted on.
4. **`/banner/modal-popups` must state the deletion count** before saving, since
   `saveAdminAppOpenPopups` is a replace-set write.

## The recommendation that was not taken

**Split.** Catalogue yes, money path no.

It unblocks 7 of 12 immediately, and the risk it accepts is bounded: the worst
catalogue mistake is visible and fixable by another edit. The risk it refuses is
the unbounded one — nothing about a phone makes payout approval safer, and the
convenience argument is weakest exactly where the stakes are highest, because
approving withdrawals is not something you want done while distracted.

If you take the split, two things should ship with it rather than after:

1. A confirm step on `/banner/modal-popups`, because replace-set deletion is not
   obvious from the UI.
2. A monitored refresh-chain store. Native tracking is now unconditional;
   enable the staged web reuse flag where its dependency is monitored.

## What is already true regardless

- Preview was observed with the old
  `ADMIN_NATIVE_SESSION_ENABLED=true` and web reuse flag, but no native session
  generation exists on that deployed revision. The new code therefore remains
  404 until a fresh generation is configured through the mixed-revision rollout
  procedure. This says nothing about production.
- `ADMIN_NATIVE_WRITES_ENABLED` was unset, and the source-owned native capability
  approval list is empty. No environment flag can currently authorize a native
  money write.
- Reward and manual-conversion writes also remain activation-blocked until their
  target-specific idempotency index and historical merchant/order claim
  migrations are applied and verified.
- All money-path screens resolve to web while `PARALLEL_RUN_APPROVALS` is empty,
  including route files already marked `ported`.
- No EAS build, installed-device run, or money-path parallel-run acceptance was
  produced by the issue #1652 review.
- Answering the policy question did not commit to a release date or waive these
  evidence gates.

## Related

- [admin-native-session-review](./admin-native-session-review.md) — the separate
  security gate for the remaining API native-session kill switches (the Expo
  client that owned `screenRegistry.ts` is deleted)

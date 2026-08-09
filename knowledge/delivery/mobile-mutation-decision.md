---
type: Policy
title: Decision brief — may an admin write from a phone?
description: The 12 blocked admin screens split into two risk classes with different answers available; what yes, no, and split each mean concretely.
tags: [audience:internal, delivery, admin]
timestamp: 2026-08-09T00:00:00Z
---

# Decision brief — may an admin write from a phone?

> **DECIDED 2026-08-09: yes, both classes.** The founder chose "yes, both" over
> the split this brief recommended, after the tradeoffs below were stated. All 12
> routes moved from `blocked` to `pending`; Phase 5 (deleting the Next.js admin)
> can complete. The brief is kept as the record of what was weighed, not as an
> open question.
>
> **What that authorises:** ledger-moving writes from a phone, including
> `/withdraw/[id]` approve/reject cashback and manual mark-paid, and
> points/reward minting. The safeguards below are no longer optional extras —
> see "Because the answer was yes, both".

This was the only decision blocking the admin → Expo migration. 38 of 50 routes
are ported; the remaining 12 are all mutation surfaces.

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

| Answer                                   | Unblocks | Phase 5         | What you accept                                                      |
| ---------------------------------------- | -------- | --------------- | -------------------------------------------------------------------- |
| **Yes, both**                            | 12       | completes       | Payout approval from a phone                                         |
| **Split — catalogue yes, money path no** | 7        | never completes | Catalogue edits from a phone; money path stays web-only, permanently |
| **No, neither**                          | 0        | never completes | Native admin is a read-only companion; web admin is permanent        |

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
2. **`ADMIN_REFRESH_REUSE_DETECTION_ENABLED=true`** (built, off by default, PR
   #1624). A device that can move balances is a device whose stolen refresh
   token must be detectable.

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
2. `ADMIN_REFRESH_REUSE_DETECTION_ENABLED=true` (already built, off by default,
   PR #1624) — writes from a device raise the cost of a stolen refresh token.

## What is already true regardless

- Nothing is enabled anywhere. `ADMIN_NATIVE_SESSION_ENABLED` gates sign-in and
  is unset.
- All 8 ported money-path screens are **read-only and unreachable** —
  `resolveScreenTarget` sends them to web while `PARALLEL_RUN_APPROVALS` is
  empty. A "no" answer changes nothing that is live.
- Answering does not commit you to a date. It unblocks work that is currently
  stalled on the question itself.

## Related

- [admin-native-session-review](./admin-native-session-review.md) — the separate
  security gate, which asks only about preview
- `apps/admin-native/src/migration/screenRegistry.ts` — the 12 entries, each
  naming the component it renders

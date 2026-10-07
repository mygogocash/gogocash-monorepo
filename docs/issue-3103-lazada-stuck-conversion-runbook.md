# Issue #3103 — Lazada stuck conversions (re-sync + claim-attach)

Operational runbook for the five Lazada Talent TH conversions that Involve
**approved / paid** while GGC still showed pending, processing, or held.

Related:

- Epic [#3273](https://github.com/mygogocash/gogocash-monorepo/issues/3273)
- Ops-only human Re-sync of the four tagged rows: [#3116](https://github.com/mygogocash/gogocash-monorepo/issues/3116) (not automated prod)
- Hold-reason product work: [#3108](https://github.com/mygogocash/gogocash-monorepo/issues/3108)
- Stale lookback root cause: [#3098](https://github.com/mygogocash/gogocash-monorepo/issues/3098)

---

## Cohort

| Involve conversion | GGC symptom (2 Oct 2026) | Action |
| --- | --- | --- |
| `687946395` | pending (member tagged) | Re-sync from Involve |
| `687946394` | pending (member tagged) | Re-sync from Involve |
| `678004800` | processing, payout 0 | Re-sync from Involve |
| `678004322` | processing, payout 0 | Re-sync from Involve |
| `787184292` | held `unattributed_manual_link` | Claim-attach → `user_id:69633368bff67c7fc8e5c7c2` |

Owner decision (2 Oct 2026): credit the untagged order through the member's
missing-order claim (order `1118418530280252`).

---

## Root cause (one line)

Four tagged rows aged out of the Involve re-read window (#3098); the fifth
arrived with no member tag and stayed quarantined as `unattributed_manual_link`,
and release-quarantined only covers `unmatched_attribution`.

---

## Code tooling (dry-run by default)

```bash
# Plan only — no Mongo / Involve (safe default):
npm --workspace=apps/api run resync:issue-3103

# Staging apply (founder-authorized staging URI only):
MONGO_URI='<staging>' npm --workspace=apps/api run resync:issue-3103 -- --apply --confirm
```

The script refuses a production-looking `MONGO_URI` unless
`ALLOW_ISSUE_3103_PROD_APPLY=1` is set after founder approval. Prefer the admin
paths below for production.

Idempotency:

- Re-sync routes through `JobService.syncConversionByConversionId` →
  `ConversionIngestService.upsertFromAuthoritativePull` (same as
  `PATCH /admin/update-conversion/:id`).
- Claim-attach stamps `raw.claim_attached_*` and refuses a second attach to a
  different member; the same member returns `already_attached`.
- Later Involve re-reads honor `raw.claim_attached_user_id` so Re-sync cannot
  re-quarantine the attached row (#3108).

---

## Live production steps (human / founder)

### A. Four tagged rows (#3116)

1. Admin → Conversions → find each conversion (search by **member** until #3055
   is live).
2. Row → **Re-sync** (`PATCH /admin/update-conversion/{conversion_id}`).
3. Confirm status / payout match Involve; wallet shows Confirmed for the member.

Conversion ids: `687946395`, `687946394`, `678004800`, `678004322`.

### B. Held untagged row (`787184292`)

`POST /admin/release-quarantined-conversion` **will refuse** this row
(`wrong_flag_reason`) — it only releases `unmatched_attribution`.

After this PR is deployed:

```http
POST /admin/claim-attach-conversion
Authorization: Bearer <approver with conversion:manage>
Content-Type: application/json

{
  "conversion_id": "787184292",
  "user_id": "69633368bff67c7fc8e5c7c2",
  "order_id": "1118418530280252",
  "note": "Owner decision 2 Oct 2026 (#3103): credit via member missing-order claim"
}
```

Expect `{ "attached": true, "restored_status": "approved" | "pending", ... }`.
Then confirm the member wallet.

If the partner status is still pending after attach, follow with one Re-sync of
`787184292` — claim-attach must survive that re-read.

### C. Before this PR (manual fallback — do not use once claim-attach ships)

There was **no** claim-attach path. Do **not** direct-write `user_id` /
`conversion_status` in Mongo (bypasses lifecycle / quest fences). Wait for this
code path, or founder-authorize a one-off via the script with
`ALLOW_ISSUE_3103_PROD_APPLY=1` after the PR is on production.

---

## Verification checklist

1. [ ] Dry-run script prints the five planned actions.
2. [ ] Staging: `--apply --confirm` re-syncs four ids without duplicate credits.
3. [ ] Staging: claim-attach on a fixture `unattributed_manual_link` row restores
      partner status and stamps `raw.claim_attached_user_id`.
4. [ ] Staging: Re-sync after claim-attach does **not** return the row to
      `quarantined`.
5. [ ] Production (#3116): four Re-syncs show Involve status + non-zero payout
      where Involve paid.
6. [ ] Production: claim-attach `787184292` → member wallet Confirmed.
7. [ ] Leave #3116 / #3103 open until founder confirms wallets; never
      `Closes` / `Fixes` from the code PR.

# SOP: missing GoGoQuest reward

Customer-facing name: **GoGoQuest (GGQ)**. Internal engine: quest task v2
(`apps/api/src/quest-task-engine`) plus the point pipeline. This is the
procedure when a member says they completed a quest and did not receive the
reward.

Money-path. A credit is **R0**. Read this document; do not invent a ledger
route. There is no `POST /admin/ledger/adjust`. There are no ledger types
`QUEST_REWARD`, `GGQ_BONUS`, or quest status `REWARD_SETTLED`.

Reply in the customer's language. English templates are below. LINE Official
Account threads are answered in Admin **Customer inbox** only
(`knowledge/product/customer-inbox.md`).

## Phase 1 — Tier 1 intake

### Immediate response

> Hello! Thank you for reaching out to GoGoCash support. We apologize for the
> inconvenience and will investigate your GoGoQuest (GGQ) reward.
>
> To verify your account and records, please send:
> 1. Your registered phone number (or the User ID from Account if you have it).
> 2. The name of the specific quest you completed.
> 3. The approximate date and time of completion.
> 4. A screenshot of the completed quest screen or reward history, if you have one.
>
> Once we have those, we will audit the record and update you as quickly as
> possible. Thank you for using GoGoCash!

### Mandatory checklist

| Field | What to collect |
| --- | --- |
| User identifier | Phone in E.164 (e.g. `+66…`) and/or the 24-character User ID |
| Quest identifier | Exact in-app title. Slug if the member has it |
| Completion time | Approximate date and time, timezone if known |
| Proof | Screenshot of completed quest or reward history |

Do not ask for passwords, OTPs, or recovery codes.

## Phase 2 — Admin audit

Use live admin (`NEXT_PUBLIC_API_URL` set). Mock mode reaches nothing.

### 1. Find the member

Admin **GoGoCash Users**. Search the phone or User ID (access-logged). Confirm
the account is active, not anonymized, not a duplicate. Copy the Mongo `_id`.

Wallet numbers stay on that user page. Do not recompute cashback.

### 2. Identify the quest and the reward kind

Admin **Quest**. Match the title and window to the completion time.

Decide **which ledger** the reward uses. They are not interchangeable:

| Kind | What the member should see | Where it is recorded |
| --- | --- | --- |
| Task v2 progress award | Points on the quest / points history | `points` row keyed by the task-v2 idempotency key (`…:epoch:N`) |
| Hand-paid winner prize (THB) | Wallet cashback, fee-exempt | Conversion `offer_name: reward_conversion_quest` |

Affiliate shopping progress is not a prize by itself. The purchase must be an
approved conversion in the quest window. A pending or quarantined conversion
does not complete the task.

### 3. Read quest progress (task v2)

Progress is not `NOT_STARTED` / `IN_PROGRESS` / `CLAIMED`. The durable fields
are:

- `current_value` vs `target_value`
- `completed` — criteria met
- `active_award` — this award epoch is live
- ledger decision `add` / `remove` with `idempotency_key`

If `completed` is false, stop. That is Scenario B.

If `completed` is true, look for the matching `points` row for that
idempotency key. Missing row with `completed: true` is Scenario A (points).
Present row is Scenario C.

Stuck outbox (pending/retryable, attempts 0) is an engineering repair, not a
hand mint. Use [quest-task-v2-reconciliation.md](./quest-task-v2-reconciliation.md).
Do not delete outbox, progress, or Point rows.

### 4. Read the wallet / conversion (THB prize)

On the user, open conversions. Filter for `reward_conversion_quest`.

- Row present with the expected amount: Scenario C.
- No row, and the campaign rules say a THB prize was due: Scenario A (THB),
  founder gate before Create Reward.
- Affiliate conversion still pending/quarantined: Scenario B.

Zero on `POST /withdraw/check` is a zero wallet, not a load error
(`knowledge/ledger/wallet-state.md`).

## Phase 3 — Remediation

Confirm the scenario and the amount with the founder before any mint.

### Scenario A — completed, credit missing

**Points (task v2).** Prefer the idempotent repair:

```
cd apps/api
node -r ./scripts/register-swc-runtime.cjs scripts/reconcile-quest-task-events.ts --limit=500 --quarantine-limit=100
```

That command does not expose an arbitrary award. If repair still does not
credit this one member, superadmin **Create Points** (`POST /point/admin-create-point`).
Action is stored as `admin_grant:…`. Cap 10,000,000. Send an `Idempotency-Key`.
Note the quest title, user `_id`, and ticket in the point name.

**THB winner prize.** Superadmin **Create Reward**
(`POST /withdraw/create-conversion-reward`). Required headers:
`Idempotency-Key`, `X-Expected-Admin-Id` (must match the signed-in admin).
Body: `user` (Mongo id), `reward_amount`, `reward_currency` `THB` or `USD`,
`reward_type` (operator label, e.g. `Manual quest grant`). This writes
`offer_name: reward_conversion_quest`, which postbacks are forbidden from
forging.

Do not credit THB to "fix" a missing points award, or points to "fix" a
missing THB prize.

### Scenario B — requirements not met

Write the unmet rule in plain language: window, minimum, pending merchant
validation, or progress short of target. No credit.

### Scenario C — already credited

Copy the point or conversion id, amount, and timestamp. Tell the member where
to look (Wallet / points history). No second credit.

## Phase 4 — Reply and close

### Credited

> Dear Customer,
> The GoGoCash team has reviewed your GoGoQuest (GGQ) inquiry.
> We have credited your reward of [amount and unit: points or THB] (Reference:
> [id]). Open the GoGoCash app and check Wallet (or the quest / points
> history, if this was a points reward).
> If the balance does not update, reply here. Thank you for joining GoGoCash
> quests!

### Requirements not met

> Dear Customer,
> The GoGoCash team has reviewed your GoGoQuest (GGQ) activity.
> Our records show the quest requirements are not fully complete because
> [specific reason, e.g. the partner has not validated the purchase yet / the
> order total was below the minimum / progress is 3 of 5].
> You can see the full requirements and your progress on the Quest page in the
> app. Please tell us if you need more help.

### Close

In the inbox thread notes: scenario, user `_id`, quest title, root cause
(outbox stuck, criteria mismatch, already paid, hand mint), and the point or
conversion id if credited. Then close.

## Forbidden

- `POST /admin/ledger/adjust` or any scripted `updateOne` on balances
- Crediting from LINE OA Manager or a personal Resend send
- Paying in the wrong unit (THB vs points)
- Bulk grants
- Mock-mode admin (`o1` ids, nothing reaches Mongo)

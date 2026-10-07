# Runbook — quarantined partner-approved holds (#3095)

## What this is

Affiliate postbacks that **the partner approved or left pending**, but our
attribution guard quarantined (`conversion_status: quarantined`) because we
could not bind the claim to a real Shop Now mint:

| `flag_reason` | Meaning | Admin Release |
| --- | --- | --- |
| `unmatched_attribution` | Member id present; no mint for that user+offer | Yes (#1874) — Admin → Conversions → Held |
| `unattributed_manual_link` | No member id (hand-pasted partner link) | No — fix the tracking link; credit separately |

Customers see these under **Pending review** (not Failed) after the #3095 UX
fix. Money stays unpaid until a reviewed release or a deliberate credit path.

## Dry-run inventory (no production writes)

From `apps/api`, with a **read-only** `MONGO_URI` (staging or a founder-approved
replica — never a write credential from an agent):

```bash
cd apps/api
MONGO_URI='<read-only uri>' npm run inventory:quarantined-partner-approved
```

Output is JSON: totals by `flag_reason`, programme, currency, and a row list
with `conversion_id` + masked member refs. Nothing is released.

For click-evidence bucketing on `unmatched_attribution` only, use the existing
review script:

```bash
MONGO_URI='<read-only uri>' npm run review:quarantined-attribution
```

## Live triage (founder / ops)

1. Run the inventory against production with a read-only URI.
2. For each `unmatched_attribution` row with a real customer: Admin →
   Conversions → Held → Review → Release (or Keep) with a reason. Preview +
   confirm required; lifecycle path only — never a direct status write.
3. For `unattributed_manual_link`: find the brand tracking link in admin that
   lacks our member tag; replace with a mintable link. Crediting customers is a
   separate money-path decision.
4. Do **not** auto-release held money and do **not** bulk `updateMany` off
   `quarantined`.

## Related

- Issue #3095 (UX + backlog), epic #3273
- Admin Release #1874
- `apps/api/src/involve/postback-attribution.ts` (`applyAttributionQuarantine`)
- Customer wallet mapper: `apps/app/src/api/walletTransactions.ts`

# Sanctions / restricted-party denylist (#2190)

[`sanctions-denylist.json`](./sanctions-denylist.json) names the countries
counsel holds closed. [`seed-market-availability.ts`](./seed-market-availability.ts)
seeds those markets at `launched: false` with a recorded `hold_reason`, and seeds
every other registered ISO-2 code at `launched: true`.

That inversion is why this file is load-bearing: **a missing hold opens account
placement in that jurisdiction.** The seed therefore refuses to run rather than
guess, in every case below.

The list is empty today. Counsel owns its content — do not invent country codes
or legal bases.

## File shape

```json
{
  "owner": "counsel-or-ops owner, e.g. a named person or role mailbox",
  "review_cadence_days": 90,
  "last_reviewed_at": "YYYY-MM-DD",
  "entries": [
    {
      "iso2": "XX",
      "legal_basis": "the authority the hold is taken under",
      "reason": "operator-visible hold reason"
    }
  ]
}
```

The checked-in file keeps `entries: []` with blank metadata so the shape is
self-documenting. The `entries` block above is an illustration of the shape only;
`XX` is not a real jurisdiction and nothing here is a sanctions claim.

## What counsel must supply per entry

| Field         | What it must contain                                                                                                    |
| ------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `iso2`        | The ISO-3166 alpha-2 code of the held country. Case and surrounding spaces are normalised.                               |
| `legal_basis` | The authority the hold is taken under — the programme, list, regulation, or written counsel instruction. Free text.      |
| `reason`      | The operator-visible sentence explaining the hold, written for whoever opens the admin panel months from now.            |

And once per file:

| Field                 | What it must contain                                                                     |
| --------------------- | ---------------------------------------------------------------------------------------- |
| `owner`               | Who owns this list. Non-blank. This is who gets asked when a market looks wrongly closed. |
| `review_cadence_days` | Positive whole number of days between required re-reviews.                                 |
| `last_reviewed_at`    | `YYYY-MM-DD` of the last review. Must be a real calendar day, not in the future.           |

### Both the reason and the basis reach the auditor

The seed writes `hold_reason` as `"<reason> — basis: <legal_basis>"`. The admin
panel (`MarketAvailabilityPanel`'s `provenance()`) renders `hold_reason` verbatim
and the schema puts no length cap on it, so composing the two into one string is
what guarantees an operator or auditor reading the row sees the authority for the
hold and not just an assertion. Write both fields as things you would be content
to have quoted back.

## Every refusal condition

Checked in this order. All fail closed, all abort the seed with exit code 1.

1. **Empty or absent `entries`** → `EMPTY_DENYLIST_MESSAGE`
   — "sanctions-denylist.json is empty. Seeding now would open account placement
   in every ISO-2 code, sanctioned jurisdictions included. Author the list first."

   This is the current state, and metadata is deliberately **not** validated
   here: while the list is unauthored, "author the list first" is the actionable
   error. A complaint about a missing `owner` on a file with nothing in it would
   send the operator after the wrong problem.

Everything below applies only once `entries` is non-empty.

2. **`owner` missing or blank** → `MISSING_DENYLIST_OWNER_MESSAGE`
   — a hold list nobody owns is a legal claim with no author, and there would be
   no one to ask when a market is wrongly closed or wrongly opened.

3. **`review_cadence_days` not a positive whole number** → `INVALID_DENYLIST_CADENCE_MESSAGE`
   — without a stated cadence the list can never be called stale, and an
   unreviewed hold list silently drifts from the real sanctions regime.

4. **`last_reviewed_at` absent, malformed, not a real calendar day, or in the
   future** → `INVALID_DENYLIST_REVIEW_DATE_MESSAGE`
   — such a date cannot prove the list was ever reviewed, so its holds are
   unverified.

5. **Stale: `last_reviewed_at` + `review_cadence_days` is before now** →
   `STALE_DENYLIST_MESSAGE`
   — a stale list is an unreviewed legal claim: it may hold a market that should
   be open, or open one that counsel has since closed.

   **This is a hard refuse. There is no override flag, by founder decision**,
   deliberately consistent with the empty-list refusal. The fix is a real
   re-review by the owner, followed by updating `last_reviewed_at` — not a flag.

6. **Any entry missing a valid ISO-2, a non-empty `legal_basis`, or a non-empty
   `reason`** → `MALFORMED_DENYLIST_MESSAGE`
   — the bad entry is not skipped. Skipping it would seed that market
   `launched: true`, which is the exact outcome the list exists to prevent.

## Reviewing the list

1. The `owner` re-reviews every entry against the current sanctions regime,
   adding, removing, and rewording holds as needed.
2. Set `last_reviewed_at` to the review date in `YYYY-MM-DD`.
3. Run the dry run and read the `HELD` lines — they print exactly what an
   operator will later see in the admin panel:

```bash
npm run seed:market-availability:dry
```

4. Only then apply, after a mongodump:

```bash
npm run seed:market-availability:apply
```

The seed inserts with `$setOnInsert`, so it never overwrites a market that
already has a recorded row — including one an operator edited by hand. Changing
a hold on an already-seeded market is an admin action, not a re-run.

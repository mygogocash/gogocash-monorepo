# A unique index can cap a read below its limit, so pin the limit in a CI call-shape test

- Lesson: Before a contract seeds rows past a read's `limit(n)`, check whether a unique index of the collection lets more than `n` rows match at all. Where it does not (Offer's `{ source: 1, offer_id: 1 }` gives a missing and a null `source` one key, so a campaign has at most two Involve rows), a MongoDB contract built with the schema's indexes cannot exceed the cap: pin the cap in the adapter's CI call-shape spec (`limit` of the call) and name the dropped-limit mutant answer-equivalent in the PR body.
- Why: The brand match's campaign read sends `.limit(2)`; the first contract seeded a synced row, a null-source row and a no-source row for one campaign, and the real replica set refused the third as a duplicate key, while the fake (no indexes) accepted it.
- Source: #6402 Part 41 (`admin/brand-match/brand-match.port.contract.ts`, `brand-match.mongo.adapter.spec.ts`)

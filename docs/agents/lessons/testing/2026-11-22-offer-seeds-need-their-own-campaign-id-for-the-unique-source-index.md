# Offer seeds need their own campaign id for the unique source index

- Lesson: The `offers` collection has a unique index on `source` and `offer_id` (`source_1_offer_id_1`). A contract that seeds several offers of one partner with no `offer_id` passes on an in-memory fake and fails on a real replica set with E11000 `{ source: "involve", offer_id: null }` while seeding. Give every seeded offer its own `offer_id` (a field no projection of the port names, so exact-key checks are unaffected), or model the index in the fake too.
- Why: In #6402 Part 40a four contract tests that stored two or more offers failed only on MongoDB, in the harness's `insertMany`, before any port call; the fake had passed all 54.
- Source: #6402 (Part 40a, `brand-pages.port.contract.ts` `offer()`)

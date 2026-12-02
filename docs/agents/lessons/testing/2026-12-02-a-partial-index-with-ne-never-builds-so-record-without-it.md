# A partial index with `$ne` never builds, so record on the indexes MongoDB accepts

- Lesson: Before a recorded spec calls `createIndexes()` on a schema, read every `partialFilterExpression`. MongoDB refuses `$ne` (and `$not`) in a partial index with code 67, `Expression not supported in partial index`, so that index exists on no server, production included. Build the schema's indexes one at a time, catch code 67 for the named index only, and assert the exact list of refused names, so the recordings run on the set production has and the spec fails if the schema is ever fixed.
- Why: #6399 Part 12 PR A. `MyCashbackClaimOtpSchema` declares `uniq_live_mycashback_claim_contact` with `otpHash: { $ne: 'consumed' }`. `createIndexes()` threw, and every step failed. Without the index, a second member's request for an address that already has a live code inserts a second row, and step 16 records that.
- Source: #6399 Part 12 PR A (`apps/api/src/user/mycashback-claim.recorded.mongo.spec.ts`)

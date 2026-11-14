# A per-item write in a migration goes by `_id`, not by an unindexed field: collect the ids in one scan first

- Lesson: When a migration does one transaction per item, give every write in it a key an index can seek by. If a second field has to move with the item and has no index, read the `_id`s once, in one scan before the loop, and update by `_id`; do not filter by that field inside the loop.
- Why: In #2229 the plain id also sits in `conversions.raw.aff_sub1` and `raw.aff_sub`, which have no index. An update by value per buyer would scan `conversions` once per buyer, and mongod writes any statement slower than `slowms` to its log with the whole command, the plain id beside its hash. One projection-only scan collects each plain id with the `_id`s of the conversions that hold it in raw, and each buyer's transaction updates by `_id` inside the same session.
- Source: #2229, #6303 (`apps/api/scripts/migrate-mycashback-buyer-id-hash.ts`)

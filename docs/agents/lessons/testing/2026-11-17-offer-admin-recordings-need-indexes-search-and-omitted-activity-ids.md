# Offer admin recordings need indexes, an empty search, and omitted activity ids

- Lesson: When recording today's offer admin routes, build indexes before an enforced write, send `search=` on GET /offer/get-coupon, and drop the server-minted `_id` from `coupon_activities` inserts.
- Why: Integrity schemas ship with `autoIndex: false`, so a ready latch still returns 503 until `createIndexes()` runs. `getCoupon` calls `search.trim()` and an omitted query is a 500. Engagement and redemption upserts leave `_id` to MongoDB, so a replay mismatches that field unless `changedRowsIn` uses `omitInsertedId`.
- Source: #6463

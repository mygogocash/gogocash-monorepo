# Pin settings upsert-insert _id in the gototrack recorded spec

- Lesson: MongoDB mints a new ObjectId server-side when `findOneAndUpdate(..., { upsert: true })` inserts without `_id` in `$setOnInsert`, so replay mismatches the response `body._id`. Add a `GototrackUserSettingsSchema.pre('findOneAndUpdate')` hook in `gototrack.recorded.mongo.spec.ts` that sets `$setOnInsert._id` to a fixed `OID(254)` when `upsert` is true (same pattern as `policy.recorded.mongo.spec.ts`). Pair with `changedRowsIn(..., { omitInsertedId: true })` for row effects.
- Why: Step `54-settings-upsert-full-create` could not replay after record despite `ObjectId.index` pinning — the insert never used the pinned counter.
- Source: #6890 fix round 1 (F4)
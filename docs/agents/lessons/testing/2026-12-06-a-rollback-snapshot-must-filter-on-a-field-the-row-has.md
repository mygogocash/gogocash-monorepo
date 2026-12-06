# A rollback snapshot must filter on a field the row really has

- Lesson: when a rollback test compares "everything the path can write" before and after a failed run, check each snapshot filter against the stored row's real shape first; admin activity rows keep the brand in `metadata.brand_id`, not a top-level `brand_id`, so filter on the nested path and add one committed-path test that counts the row the same way.
- Why: a filter on a field the row does not have matches nothing on both sides, so the before/after comparison passes even when the activity row leaks out of the failed run, and the rollback test proves nothing for that collection.
- Source: #6464 Part 8, PR B (`brand-routes.service.mongo.spec.ts`)

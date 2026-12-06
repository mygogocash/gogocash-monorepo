# Record a rival's schedule at the stamp boundary

- Lesson: When a rival write sets a predicate and the same service run later updates the row again, capture the first write's match count and the stored predicate fields immediately after the write. Put those values in the recorded effects so a filter mutation can fail with command comparison turned off.
- Why: The erasure run can erase a listed follower whose deletion was independently requested. The guarded follower stamp must leave that request's schedule intact even though erasure still follows. Step 064 records the rival's schedule after the stamp attempt and catches a missing request predicate.
- Source: #6399 Part 7b, PR A (`user-p7b-erasure.recorded.mongo.spec.ts`, step 064)

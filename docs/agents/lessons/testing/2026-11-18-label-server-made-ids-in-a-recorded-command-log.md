# Label server-made ids in a recorded command log, as the outputs do

- Lesson: When a recorded step's own write inserts a row (an upsert's server-made `_id`) and a later command in the same step filters on that row, the command log carries a new id on every run. Map each server-made ObjectId in the command log to the same `generated-<n>` label the outputs use, and keep seeded ids as hex. Steps that send only seeded ids are unchanged by it, so existing recordings stay byte-identical.
- Why: On #6462 Part 5, a compensation journals a row and the worker then claims it by `_id` in the same step. Steps 30, 32, 33, 40 and 45 recorded a fresh hex `_id` in the claim's fence and failed their own replay. With the labels, all 45 steps replay byte-identical in three time zones.
- Source: #6462 Part 5

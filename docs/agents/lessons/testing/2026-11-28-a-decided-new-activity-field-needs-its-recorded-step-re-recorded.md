# A decided new field in an activity row needs that one recorded step re-recorded

- Lesson: When a founder call adds a field to an activity row that a recorded step captures, run the module's `*.mongo.spec.ts` set before the push. Then delete only that step's file, re-record it with `RECORD_RESPONSES=1`, prove the change is the new field alone (a structural JSON compare, and `git status` on the recordings folder listing that one file), and give the reason in the PR body.
- Why: On #7149, call 5A added `thread_ids` to the list read row. `support-inbox-list` step 29 (an unlinked Messenger chat found by its id) then failed in CI's real-MongoDB shard 7 of 8 until it was re-recorded on purpose.
- Source: #7149 (review `7149-3e69dcd`, M2)

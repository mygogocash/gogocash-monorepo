# Prove a malformed-id step covering two id constructors with two guards

- Lesson: When a single malformed-id recorded step covers two `new Types.ObjectId(...)` constructors in sequence, prove it with two mutants: one guarding the first constructor alone (equivalent because the second throws the same `BSONError`) and one guarding the whole route (killed).
- Why: On #6966 fix round 1, guarding the `:2189` CAS constructor alone changed nothing because `:2225` threw the same `BSONError`; guarding the whole route turned step 510 from 500 to 401.
- Source: #6966 (`notes/reviews/6966-55b207a.md`)

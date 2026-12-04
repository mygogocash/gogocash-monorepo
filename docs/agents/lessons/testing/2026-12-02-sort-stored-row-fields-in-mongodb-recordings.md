# Sort stored-row field order when recording MongoDB row effects

- Lesson: When a recorded spec captures stored rows (`changedRowsIn`) after upserts, sort each row's fields in the spec before the recording is written, and leave the command timeline and the answers in their recorded order. Compare field order separately from answer and command order when regenerating.
- Why: #7381 regenerated twice from an empty folder produced all eight fixtures with the same answers, commands and stored values, yet five files differed in bytes between the two runs, because MongoDB returns an upserted row's fields in the order the write built them and that order varies. Replay compares structurally, so it never noticed. With the fields sorted, two regenerations (and a `TZ=UTC` one) are byte-identical.
- Source: #7381 (#6462 Part 13, PR A), fix round 2, first-pass L1

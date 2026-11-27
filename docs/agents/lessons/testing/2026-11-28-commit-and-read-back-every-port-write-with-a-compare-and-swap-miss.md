# Commit and read back every port write, and give each compare-and-swap a miss

- Lesson: Give every port write a contract case that commits the update document the service sends and reads the row back field by field, with a decoy that a dropped predicate reaches first. Give a compare-and-swap write a case where the row is stored under another value: `matchedCount` 0 and every row unchanged. Check an upsert's returned row against the stored one, on insert and on update.
- Why: On #6929 the score-state update and the projection upsert appeared only in rollback cases, which pin the session and nothing else. Dropping the state's hash predicate (M11), writing a drifted frozen score (M12b), upserting without `upsert` (M14) and writing a drifted board score (M16) all passed both contract legs.
- Source: #6929 (fix round 1, H3)

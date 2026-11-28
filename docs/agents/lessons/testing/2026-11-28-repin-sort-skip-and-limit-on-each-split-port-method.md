# Re-pin sort, skip, and limit by answer on every port method split from a shared read

- Lesson: When a move splits one shared read (such as a generic paginate helper) into separate per-model port methods, pin each method's sort, skip, and limit by answer in its own contract.
- Why: Recordings captured on the old shared read may pin only one caller path; on `#6908`, `M11` and `M12` passed every answer until pinned per split method.
- Source: #6908 (`notes/reviews/6908-430caf2.md`)

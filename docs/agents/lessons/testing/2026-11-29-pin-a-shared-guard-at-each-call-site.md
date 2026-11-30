# Pin a shared guard at each call site

- Lesson: When a read scan and guarded write share a predicate, give each operation a seed that exposes removal of its own predicate by an answer.
- Why: #7252's null-list seed exposed the scan mutant but left a write-only change visible only in the MongoDB command filter.
- Source: #7252

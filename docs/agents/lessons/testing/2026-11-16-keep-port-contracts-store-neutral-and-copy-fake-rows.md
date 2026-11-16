# Keep port contracts store-neutral and copy rows in `FakeDocument`

- Lesson: Keep port contract error assertions store-neutral instead of matching MongoDB `BSONError` or `CastError` names, check database-down paths against specific failures, and pass shallow copies (`{ ...row }`) into non-lean `FakeDocument` wrappers.
- Why: Matching MongoDB error names breaks valid Postgres adapters (#6613 F1), accepting any error passes a swallowed-failure bug (#6613 F3), and wrapping live fake rows lets later writes mutate an earlier held non-lean result (#6583 F1).
- Source: #6613, #6628, #6583

# Pin ordered multi-writes in CI using stub models with a shared call list

- Lesson: To test an ordered multi-write in CI without MongoDB, wire the real service over the real adapter with stub models whose calls push step names onto one shared array, make the nth stub throw, and assert both the rejection and the call list.
- Why: In `#6663` fix round 1, five CI-run tests built this way killed "service swallows" and "write reordered" mutants (`E7`, `E8`–`E11`, `R3`) that otherwise died only in `*.mongo.spec.ts`.
- Source: #6663

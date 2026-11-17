# Build a bug fix after a move PR that pins the bug merges

- Lesson: When a data-access move PR intentionally preserves a known bug and pins that behavior in its contract, build the bug fix after the move PR merges and against the moved code.
- Why: On `#6712` and `#6714`, `#6712`'s move contract pinned `#6714`'s refusal behavior, so fixing the old code first would conflict with the move and force recordings to be re-recorded.
- Source: #6712, #6714

# A "skip the orphan check when narrowed" rule that counts `.only` as narrowed turns a committed `.only` into a green recorded file with only a console.warn

- Lesson: A "skip the orphan check when narrowed" rule that counts `.only` as narrowed turns a committed `.only` into a green recorded file with only a console.warn; apps/api has no `jest/no-focused-tests`, so add that lint or keep `.only` strict when CI is set.
- Why: #6785's `hasFocusedTests` skip passed a full `it.only` run (11 skipped, 1 passed).
- Source: #6785 ([6785-5c3cc59])

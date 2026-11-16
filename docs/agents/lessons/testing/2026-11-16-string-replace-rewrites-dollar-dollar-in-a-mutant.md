# String replace rewrites dollar-dollar in a mutant

- Lesson: Apply a mutant with `split` and `join`, or a replacer function, then parse the result before the run. A suite that fails to load is an invalid mutant, not a kill.
- Why: On 16 Nov 2026 (#6582) `String.prototype.replace` turned MongoDB `'$$NOW'` into `'$NOW'`, so several mutants died because the field was missing. Re-run correctly, one of them died on exactly its one target test.
- Source: #6582

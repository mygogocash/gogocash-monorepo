# Every edit of a mutant job must parse on its own

- Lesson: The mutant session tool parses the file after EACH edit of a job, not once after the last, and refuses an edit that does not parse (`INVALID`, never a kill). A mutant built from two edits whose first one opens a block (a `try {` now, its `catch` next) is refused at the first. Write such a mutant as one edit that is valid by itself, such as `.exec().catch(() => null)` for "swallows a store error".
- Why: #6402 Part 27c's `W-swallow` (open a `try`, then close it with a `catch`) was refused with "Expected a semicolon" and showed as a survivor until it became the one-line `.catch(() => null)`.
- Source: #6883 (#6402 Part 27c, `6402-part27c-evidence/tools/mkjobs.mjs`)

# Classify recorded mutant kills from Jest pretty-format hunks without editing the recorder

- Lesson: To separate answer kills from command-only kills without touching the shared recorder, format the committed recording with Jest's `pretty-format` (sorted keys) and map each `@@ -a,b` hunk of `toStrictEqual` onto it, stopping each hunk after its `a/b` line counts.
- Why: Reading past a hunk's `a/b` counts pulls Jest's code frame in as context; mapping hunks classified 12 mutants in place on #6890 without scratch copies.
- Source: #6890 (`notes/reviews/6890-4a1d7a8.md`), #6906 (`notes/reviews/6906-9a6806a.md`)

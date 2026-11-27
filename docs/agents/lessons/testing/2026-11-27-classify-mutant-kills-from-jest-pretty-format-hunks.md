# Classify recorded mutant kills from Jest pretty-format hunks without editing the recorder

- Lesson: To tell an answer kill from a command-only kill without editing the shared recorder, render the committed recording with Jest's `pretty-format` (sorted keys) and map each `@@ -a,b` hunk line of the `toStrictEqual` failure onto it, stopping each hunk after its `a/b` line counts.
- Why: Reading past a hunk's `a/b` counts pulls Jest's code frame in as context; mapping hunks classified 12 mutant runs in place on #6890 under the no-scratch-copy rule.
- Source: #6890 (`notes/reviews/6890-4a1d7a8.md`)

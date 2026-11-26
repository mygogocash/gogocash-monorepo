# `it.each` rows shorter than the callback make Jest pass a done callback

- Lesson: When an `it.each` table mixes row lengths (optional trailing cells), Jest compares the callback's declared parameter count with each row's length and, for a shorter row, passes `done` as the extra parameter; an `async` callback then fails with "Test functions cannot both take a 'done' callback and return something", and its unawaited work can keep the run alive until the test timeout. Pass each case as one tuple (`table.map((c) => [c[0], c])`) and destructure inside, or pad every row to the same length.
- Why: the old-versus-new probe of #6402 Part 16 (24 session and 14 lockout cases, some with an injected failure and some without) hung for its full 300-second timeout per case until the table was passed as one tuple per case.
- Source: #6402 Part 16 (the probe in the PR body), 23 Nov 2026

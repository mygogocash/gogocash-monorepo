# Name the commit a PR body is talking about

- Lesson: Write PR text against a named SHA and a tense. Before `gh pr edit --body-file`, read the newest `userContentEdits` entry and skip the PR if that edit is not yours.
- Why: On 13 Nov 2026, bodies for five Draft PRs said the head was unchanged four minutes after main had been merged into #6292. Every session commits as one author and edits as another, so authorship cannot tell them apart, and a body-file edit replaces the whole body.
- Source: #6292

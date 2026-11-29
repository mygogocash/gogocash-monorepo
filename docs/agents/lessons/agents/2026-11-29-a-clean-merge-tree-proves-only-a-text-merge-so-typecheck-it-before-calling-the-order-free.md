# A clean merge-tree proves only a text merge, so typecheck it before calling the merge order free

- Lesson: `git merge-tree` exit 0 only proves two open PRs merge as text. Build the merge-tree OID in a scratch tree and typecheck it before calling merge order free.
- Why: #7149 and #7153 merged clean and failed `tsc` (TS2304, then TS2345).
- Source: #7153 (`notes/reviews/7153-ef20bf43-firstpass.md`)

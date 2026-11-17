# Check that a path list is non-empty before passing it to git archive

- Lesson: Verify a generated path list is non-empty before passing it to `git archive`, and brace zsh object paths as `"${T}:path"` (see [brace-a-zsh-variable-before-a-colon](../agents/2026-10-23-brace-a-zsh-variable-before-a-colon.md)).
- Why: In `#6668`, `git show $T:scripts/x.mjs` hit zsh's `:s` modifier, printed a tree listing instead of paths, and left an empty path list that made `git archive` export the entire repository tree.
- Source: #6668

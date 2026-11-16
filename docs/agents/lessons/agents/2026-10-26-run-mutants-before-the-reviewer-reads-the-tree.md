# Run mutants before the reviewer reads the tree

- Lesson: Run mutants before dispatching the reviewer, or tell the reviewer to read git show and git diff HEAD.
- Why: On 26 Oct 2026 the author's mutant runs in an executor worktree changed three service files while a reviewer was reading that same tree, so the reviewer saw edits appear and disappear.
- Source: #6655 (this PR), coordinator's notes, 26 Oct

# Clone mutant trees only from a clean worktree and byte-compare before sweeping

- Lesson: Run mutants in their own worktree or clone, never alongside another test run in the same tree, and never clone from a tree while a sweep is editing it; clone from the clean worktree first and verify touched files with `cmp` or `diff -rq` before starting.
- Why: On `#6695` a quiet `test:pg` baseline loaded a live `B2` mutant from a shared worktree; on `#6770` `tree2` was cloned 4 seconds after sweep 1 began and carried mutant `A01`; on `#6784` a copy of an active sweep clone carried a `completeDeleted` mutant and failed 4 control tests.
- Source: #6695 ([6695-b022cda]), #6770 ([6770-b04dc17]), #6784 ([6784-963d5eb])

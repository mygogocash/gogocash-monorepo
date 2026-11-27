# Isolate which contract assertion pins a field using an in-place removal plus control run

- Lesson: To prove which contract assertion pins a specific field or invariant, temporarily remove earlier assertions in place, run a no-mutant control followed by the mutant (restoring with `git checkout` and hash check).
- Why: Removing the key-set loop and slug list on #6931 proved readiness failed open (`blockers: []`) under M10 while the control passed 26/26 and 25/25.
- Source: #6931 (`notes/reviews/6931-5207c66.md`)

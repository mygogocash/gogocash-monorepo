# Run script-inventory checks in a real git checkout, never a git-archive lane

- Lesson: Run `audit:script-inventory` and `src/audit/script-inventory.spec.ts` only in a real `.git` checkout (putting `audit:script-inventory` last in generator loops), never in a `git archive` lane, and never count a `fatal: not a git repository` failure there as a mutant kill.
- Why: `trackedFiles` runs `git ls-files`, so in `#6643` round 2 it aborted a generator loop after four git-free generators, and in `#6663` mutant B3 it failed in a `git archive` lane with no `.git`.
- Source: #6643 round 2, #6663

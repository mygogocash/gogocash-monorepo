# Initialize a one-commit git repo in scratch clones before running inventory generators, and read the command's exit code

- Lesson: When running `audit:script-inventory`, `audit:api-route-inventory`, or `src/audit/script-inventory.spec.ts` inside a `cp -c -R` clone or a `git merge-tree` + `git archive` scratch tree that has no `.git`, run `git init`, `git add -A`, and one commit inside the scratch folder first, and read the generator's own exit code rather than a pipe's (`| tail`).
- Why: Without `.git`, `audit:script-inventory` fails with `not a git repository` (`git ls-files`) and `audit:api-route-inventory` exits `LOCAL_GIT_STATE_UNAVAILABLE` (`#6753`), while piping to `tail` on `#6603` round 5 hid the failure with exit 0 and left the files looking identical because nothing was written.
- Source: #6603 ([6603-091a110]), #6753 ([6753-c01e018], [6753-ce64683])

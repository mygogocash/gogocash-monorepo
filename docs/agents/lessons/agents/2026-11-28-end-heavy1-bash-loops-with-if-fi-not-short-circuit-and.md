# End bash loops under heavy1 with if/fi rather than [ $rc -ne 0 ] && ...

- Lesson: In a bash loop run under `heavy1`, end the loop body with `if [ $rc -ne 0 ]; then ...; fi` (and read per-run `rc` lines) instead of `[ $rc -ne 0 ] && ...`.
- Why: Ending a bash loop body with a false `[ $rc -ne 0 ] && ...` short-circuit exits the subshell with status `1`, making `heavy1` report exit 1 even when every iteration passed (`#7114`).
- Source: #7114 (`notes/reviews/7114-15697ca.md`)

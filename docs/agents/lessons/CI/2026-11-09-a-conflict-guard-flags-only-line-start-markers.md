# A conflict guard flags only a line that starts with seven marker chars

- Lesson: Flag a line as a merge conflict only when it starts with seven `<`, `|`, or `>` followed by a space or end of line (the rule in `scripts/check-conflict-markers.mjs`). Never fail on a line that merely contains that text mid-line. When an app keeps a standalone copy of the shared rule (admin `check-merge-conflicts.mjs`), pin the copy with a child-process test that runs the script, not only the exported helper.
- Why: A substring match failed `npm run build -w gogocash-admin` at prebuild because `adminDesignSetBaseline.test.ts` (#5751) holds marker text in string fixtures; Docker `build:standalone` skips prebuild, so the image stayed green while local/main builds broke. A unit call of `hasConflictMarker` alone still passes if the entry point, `main()`, or the match rule regresses.
- Source: #5906 (found on main `83c5804fd`; R1 child-process wiring)

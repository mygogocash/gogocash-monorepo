# Mutate every file a round changed in a delta re-check, including untested CLI scripts

- Lesson: In a delta re-check, mutate every file the round modified, including CLI entry scripts that no automated test imports or spawns.
- Why: On #6979 round-2 re-check, a rewrite made `${path.sep}` in the CLI script's `--totals` filter load-bearing: dropping it caused `--totals` to exit 0 and write nothing while all 528 `src/audit` tests stayed green.
- Source: #6979 (`notes/reviews/6979-75a2933.md`)

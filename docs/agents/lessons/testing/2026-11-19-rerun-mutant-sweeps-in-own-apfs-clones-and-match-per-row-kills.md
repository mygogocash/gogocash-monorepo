# Re-run mutant sweeps in clean APFS clones and compare per-row kill counts

- Lesson: After reading a sweep generator end to end, re-run frozen `jobs*.json` or regenerated jobs in clean APFS clones (CI column with `SESSION_NO_MONGO=1` outside `heavy1`, MongoDB column in one `heavy1` slot, each clone with its own `--cacheDirectory`), compare failing-step counts per row against the PR table, and count kills only on named test failures with zero suite load errors.
- Why: Comparing only totals hides false kills from disk-full windows or suite load failures, while per-row comparison across isolated clones verified all 119/55 rows on `#6786` and 113 mutants on `#6801`.
- Source: #6786 (6786-4236c6a), #6801 (6801-fbdc266)

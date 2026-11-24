# Pass --noEmit with tsc --listFilesOnly in apps/api

- Lesson: Always pass `--noEmit` alongside `tsc --listFilesOnly` in `apps/api` because `allowImportingTsExtensions` triggers `TS5096` without it. Without `--noEmit`, `tsc` exits 1 and prepends a diagnostic line to stdout, inflating the file count by one.
- Why: The #6869 PR body reported 8,694 files because the missing `--noEmit` prepended a TS5096 diagnostic line above the 8,693 program files.
- Source: #6869 (6869-89beefb-r2.md), 23 Nov 2026

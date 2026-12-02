# oxlint skips a file whose name contains -min., .min. or _min.

- Lesson: oxlint 1.95 treats a file as a minified bundle and never lints it if its name contains `-min.`, `.min.` or `_min.` (case-sensitive, file name only). A directory run leaves the file out without a word. A run that names only that file prints "No files found to lint" and exits 1. Do not name a source or test file that way. To prove coverage, compare `number_of_files` from `oxlint --format=json .` with `git ls-files` for the same extensions.
- Why: `apps/app/src/__tests__/resolve-withdraw-fee-and-min.test.ts` was the one tracked file oxlint left out: 2,686 linted of 2,687. The file was renamed to `resolve-withdraw-fee-and-minimum.test.ts`, and the count is now 2,687.
- Source: #7420 Part 1 (branch `chore/lint-app-packages-oxlint`), 3 Dec 2026

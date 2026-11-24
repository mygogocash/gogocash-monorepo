# Keep IANA time-zone names out of sed delimiters and shell globs

- Lesson: Never use an IANA time-zone name such as `America/Los_Angeles` as a `sed` delimiter, file name, or glob because it contains a slash. Pass the label through `awk -v` or sanitize slashes first.
- Why: In the #6873 done-check, `sed "s/^/[zone] /"` broke on time-zone names containing `/`, dropping probe output lines for two zones until re-run.
- Source: #6873 (6873-ec343af-donecheck.md), 23 Nov 2026

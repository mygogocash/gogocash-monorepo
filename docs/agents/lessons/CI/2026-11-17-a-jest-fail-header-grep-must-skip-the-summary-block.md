# A Jest FAIL header grep must skip the summary block

- Lesson: A step that lists failing suites from a Jest log must match the per-suite headers by their path root (for apps/api, `^FAIL (src|test)/`) and skip the "Summary of all failing tests" block, which repeats every failing header with its path from the rootDir. Put the lines in a code fence, and prove the step by running its own script under `bash -e` over a fixture log that holds both kinds of header.
- Why: Jest 30 prints that block when a run has more than 20 suites, so #6699's `^FAIL ` grep listed 8 failing suites as 16 lines, and a reader could count 16 failing suites.
- Source: #6699

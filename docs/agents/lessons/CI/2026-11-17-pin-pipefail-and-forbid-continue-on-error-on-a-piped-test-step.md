# Pin pipefail and forbid continue-on-error on a piped test step

- Lesson: When a workflow step pipes a test command to `tee`, its contract test must pin `set -euo pipefail` on the line directly before the command and must forbid `continue-on-error` anywhere in the file. A check on the command's text alone is not enough. For a block run by hand, see [stop a by-hand preview push when readiness fails](2026-11-14-stop-a-by-hand-preview-push-when-readiness-fails.md).
- Why: Removing `pipefail` from #6699's nightly step left all 145 contract tests green, while the step exited 0 on a failing run, because `tee` hides the test command's exit code. The night went green with failing suites, which is the failure that nightly run exists to end.
- Source: #6699

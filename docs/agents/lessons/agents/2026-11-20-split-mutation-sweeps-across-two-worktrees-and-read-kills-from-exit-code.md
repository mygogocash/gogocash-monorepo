# Split mutation sweeps across detached worktrees and read kills from exit codes

- Lesson: Run a mutation sweep across two detached worktrees in parallel (`heavy1` has three slots) by passing each tree path via an environment variable, and detect kills from the exit code rather than the word `failed` in the `Tests:` line.
- Why: A suite that fails to run prints no failed-test count; on #6817, checking only the `Tests:` line labeled SV5 a survivor even though its CI exit code was 1 (`Test Suites: 1 failed`).
- Source: #6817 (6817-dd462ee-firstpass). See also [detect-jest-kills-under-quiet-from-tests-failed-not-bullet-lines](../testing/2026-11-19-detect-jest-kills-under-quiet-from-tests-failed-not-bullet-lines.md).

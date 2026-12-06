# Pass the recording folder literal through test helpers

- Lesson: Pass the folder name as the first literal argument at the recorded spec’s call site and forward it through the helper to `useIdentityApp`.
- Why: The affected MongoDB planner can select a suite through a literal inside its helper, while the independent DevSecOps preflight requires the literal in the spec itself. See [the replay call-site lesson](2026-11-27-write-a-recordings-folder-literally-at-its-replay-call.md).
- Source: #7300

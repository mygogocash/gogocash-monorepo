# Replay a PR's real-MongoDB suites also on main plus each open PR that edits the same service

- Lesson: When a review replays a PR's real-MongoDB suites, also replay them on main plus each open PR that edits the same service.
- Why: #7149 alone changed a recorded answer (support-inbox-list step 29 gained activity `metadata.thread_ids`), which its PR CI cannot see because it skips `*.mongo.spec.ts` (found in the #7153 review, against #7149).
- Source: #7153 (`notes/reviews/7153-ef20bf4.md`)

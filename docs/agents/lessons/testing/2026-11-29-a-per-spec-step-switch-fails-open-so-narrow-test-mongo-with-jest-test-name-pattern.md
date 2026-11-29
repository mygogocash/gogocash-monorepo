# A per-spec step switch fails open, so narrow test:mongo with JEST_TEST_NAME_PATTERN

- Lesson: Narrow `npm run test:mongo` to one step with `JEST_TEST_NAME_PATTERN='<step>$'` (forwarded since #6890), and do not add a per-spec step switch: a switch that skips the other steps fails open when the folder check excuses every skipped recording, while the pattern fails closed.
- Why: #7136 added `SUPPORT_P9B_STEPS` and a lesson claiming the runner cannot pick a step. A mistyped step name ran zero steps and exited 0 (65 skipped, 1 passed), where the pattern exits 1 (66 skipped).
- Source: #7136 (`notes/reviews/7136-b3307a8.md`, `notes/reviews/7136-ffddfa18-firstpass.md`)

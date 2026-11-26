# Check clock skew and read limits before calling a command-only kill answer-equivalent

- Lesson: Never treat a command-only kill as unable to have an answer decoy without checking two conditions: clock skew between `RECORDED_AT` plus step minutes and the sweep's `now` (which pins a write-time guard without a second writer), and saturating the read's `limit` (e.g., 20,000 newer orders of another member or offer) so an in-memory-repeated DB filter changes the answer.
- Why: On `#6893`, `ML26`, `ML19` and `ML20` were listed in the PR body and initial verdict (`1052c0b`) as unable to have an answer decoy, yet died on an answer in a scratch probe once those conditions were seeded.
- Source: #6893 (`notes/reviews/6893-e218025.md`)

# Assert post-stop silence when testing a check that sits outside a per-row catch

- Lesson: When a check must sit outside a per-row `catch`, assert what the run does after stopping (no next scan, no per-row `"failed"` log), not only that the next row was skipped.
- Why: In `#6795`, the award-loop unit test passed even with the check moved inside the per-row `catch`, and only the nightly MongoDB overlap spec caught it.
- Source: #6795 (6795-c022a57)

# Advance the mock clock between recorded steps that write timestamps

- Lesson: Advance the frozen clock between recorded steps that write timestamps, including a later step that must not share the earlier step's time.
- Why: In #6586 the frozen clock hid `updatedAt` on the recorded writes. In #6573, step 44 ran at the same frozen time as step 06, so a flow-health failure that overwrote `last_ok_at`, or left `last_run_at` unmoved, would pass the recordings.
- Source: #6573, #6586

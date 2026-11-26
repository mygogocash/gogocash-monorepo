# Reset env vars and modes between steps and verify every step passes alone

- Lesson: Reset every environment variable and mode a recorded step sets before the next step (or give each step its own `it`), and verify solo step execution once—gating `replayStep` on an `ONLY_STEP` env var in a scratch tree when steps share one `it`.
- Why: In #6907, `INVOLVE_XTRA_MARKETS` set in step 22 leaked into steps 23, 32, 50, and 51, which all failed when run alone.
- Source: #6907 (6907-0546433.md), 23 Nov 2026

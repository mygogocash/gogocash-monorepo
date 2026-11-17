# Give Antigravity short, foreground work only

- Lesson: Give Antigravity runs (both Gemini Hydrogen and Gemini Argon) short, foreground work only, with reviews running single spec files directly; route long suites to Cursor, Grok, or the coordinator.
- Why: Antigravity runs fail with `"Antigravity stopped this turn because of an error"` when waiting on a background command or blocking for a test-lock slot.
- Source: 16 Nov runs (the Stage 1 survey; the #6620 re-check)

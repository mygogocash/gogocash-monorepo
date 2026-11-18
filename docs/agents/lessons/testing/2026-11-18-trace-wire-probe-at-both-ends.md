# Trace a wire probe at both ends

- Lesson: Trace a wire probe at both ends: record each statement when it is sent and when it is answered.
- Why: A reply-only trace hid that RESET ALL was never sent, which looked like a reordering until the send side was recorded (#6725 review).
- Source: #6725 ([6725-e1f88a1])

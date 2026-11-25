# Probe static env-scrub guards with reverse spreads and post-scrub assigns

- Lesson: Probe any static env-object scrub guard with reverse spread order (`{ ...process.env, ...scrub() }`, `{ GIT_DIR, ...scrub() }`) and with member assignments made after a scrubbed binding.
- Why: Spreading a scrubbed object never deletes keys already set before it, so a static guard checking only after the scrub call accepts both bypasses.
- Source: #6991 (`notes/reviews/6991-251f12f.md`)

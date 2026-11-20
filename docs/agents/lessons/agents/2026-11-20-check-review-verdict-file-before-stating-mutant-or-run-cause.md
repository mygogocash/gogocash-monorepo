# Check the review verdict file before stating why a mutant or run behaved as it did

- Lesson: When drafting a lesson's Why line about a mutant or run outcome, read the review verdict file rather than relying solely on the one-line `LESSON:` summary, which can invert the cause.
- Why: On #6813 file 49, the draft claimed mutant x30 survived without a no-op step, whereas `6802-e834c88.md` showed step 094 pinned it and x30 was equivalent.
- Source: #6813 (6813-7c61805)

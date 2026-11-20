# Check the review verdict file before stating why a mutant or run behaved as it did

- Lesson: When drafting a lesson's Why line about a mutant or run outcome, read the review verdict file rather than relying solely on the one-line `LESSON:` summary, which can invert the cause.
- Why: On #6813 file 49, the draft said mutant x30 "survived without a recorded no-op step", whereas `6802-e834c88.md` says step 094 pins it and x30 is "Equivalent today".
- Source: #6813 (6813-7c61805)

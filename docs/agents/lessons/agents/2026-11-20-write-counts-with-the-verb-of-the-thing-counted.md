# Write test counts with the verb of the outcome being counted

- Lesson: Phrase counts unambiguously using the verb of what is counted: write `failing 0 of 60` or `passing 60 of 60` instead of `passing 0/60`, which reads as zero passes.
- Why: On #6813 file 67, the source fact stated 3 of 50 failed on disk and 0 of 60 failed on RAM disk, which inverted if written with `passing`.
- Source: #6813 (6813-bebb189-r2)

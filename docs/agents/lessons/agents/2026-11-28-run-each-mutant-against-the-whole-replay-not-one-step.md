# Run each mutant against the whole recorded replay, not only one step

- Lesson: Run each mutant against the full recorded suite rather than stopping after testing only one expected step.
- Why: Another step in the suite may still kill a mutant that leaves the initially targeted step green (advisory mutant `SW20` on `#6908` died at step 11).
- Source: #6908 (`notes/reviews/6908-430caf2.md`)

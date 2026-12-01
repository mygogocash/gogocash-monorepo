# Record null journal preimages

- Lesson: When recording a journal rollback, cover a null preimage for each restored collection. Leave the row absent before apply so rollback must delete the row that apply created. Abort once after the delete and verify the row survives.
- Why: The seeded projections in #7259 covered replacement only. An empty projection delete filter and a delete outside the transaction both passed replay until the recordings exercised the delete and its row effects.
- Source: #7259, #6403 Part 7 PR A, fix round 1.

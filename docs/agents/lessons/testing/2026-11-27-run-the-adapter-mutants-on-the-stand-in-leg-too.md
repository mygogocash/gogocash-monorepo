# Run the adapter mutants on the stand-in leg too

- Lesson: Run every adapter mutant through the contract on both legs, the in-memory stand-in that PR CI runs and the replica set, and read the two results apart. A mutant that dies only on MongoDB points at a stand-in that diverges from it. Two common ways: replacing the row before choosing which version to answer (so `returnDocument: 'before'` answers the row after the write), and ignoring an option the adapter never sends (`upsert`). Make the stand-in answer the pre-image, and refuse any option it does not model.
- Why: In #7108's first pass, mutants B10, B11 and B24 passed the CI leg and failed only on MongoDB. After the fix, the stand-in kills them too. A replica-set run is the only other place they die, and PR CI never runs one.
- Source: #7108

# A defensive branch no real store can reach needs its own stand-in test

- Lesson: When code refuses an answer that real MongoDB and the fake stand-in never give (for example an upsert answer with no boolean `updatedExisting`), the shared port contract cannot reach the refusal, so no contract case pins it. Give that branch its own unit spec with a stand-in model that resolves a chosen answer, and cover every shape of the bad answer (field missing, parent missing, null, wrong type), the two good answers, and the call shape sent.
- Why: In #7387 the refusal of an unverifiable conversion first write could be replaced by `return true` and no test failed (review mutant I05, advisory finding M5, binding L5). A money write that goes on when the store did not say whether it inserted is exactly what the branch exists to stop.
- Source: #7387 (review mutant I05, advisory finding M5, binding L5).

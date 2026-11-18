# In a mutation harness that runs real-MongoDB specs through jest direct

- Lesson: In a mutation harness that runs real-MongoDB specs through jest direct, require `passed === total` in the baseline and before calling a mutant SURVIVED: a Mongo spec that did not get its URI skips and reports no failure (the repo's runner guards this with "every spec file ran a test"; jest direct does not).
- Why: Jest direct has no such guard, so I added the check to the harness before the first real-MongoDB sweep (a baseline of 0 tests would otherwise read GREEN).
- Source: #6783 ([6783-5d68e69])

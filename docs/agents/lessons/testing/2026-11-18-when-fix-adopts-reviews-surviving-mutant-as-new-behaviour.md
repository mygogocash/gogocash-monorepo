# When a fix adopts a review's surviving mutant as the new behaviour (here R15 and R24)

- Lesson: When a fix adopts a review's surviving mutant as the new behaviour (here R15 and R24), re-run the inverse mutant (the old behaviour) to show a test pins the decision; re-running the original mutant is a no-op.
- Why: #6760 r2: R15-inv and R24-inv were each killed by exactly one test.
- Source: #6760 ([6760-962a69c-r2])

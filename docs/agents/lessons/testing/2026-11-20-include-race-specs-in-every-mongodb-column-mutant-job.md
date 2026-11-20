# Include the PR's race spec in every MongoDB-column mutant job

- Lesson: Run the PR's `*.race.mongo.spec.ts` alongside the contract and recorded specs in every MongoDB-column mutant job.
- Why: On #6827, omitting `involve-click-write.race.mongo.spec.ts` left the race outcome unmutated until adding it killed C1, C7, T7, N4, H10, G3, S1, and two atomicity-bypass mutants.
- Source: #6827 (6827-1878a89)

# Repeat cross-collection Promise.all recorded specs 20+ times under load and name steps

- Lesson: `commandLog`'s `concurrentReads` sorts finds only within one collection, so two `Promise.all` reads on different collections log in driver start order; repeat the whole spec 20+ times under load before trusting it, and name those steps in the PR body.
- Why: On #6821, 29 GoGoPass steps relied on waiver before bonus even though the PR body named only the four barrier steps concurrent.
- Source: #6821 (6821-a621f2e)

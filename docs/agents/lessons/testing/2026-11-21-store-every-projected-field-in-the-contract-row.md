# Store every projected field in the contract row

- Lesson: An exact-keys contract test pins only the projected fields its stored row holds. Store every projected field in that row, and a full embedded document for a dotted projection, or a narrowed projection passes the contract on the fake and on MongoDB.
- Why: On #6835, R9 (`quest_synthetic_reward` dropped) passed every CI-run test and both contract runs; only the nightly recorded spec caught it.
- Source: #6835 (narrowed projection), 21 Nov 2026

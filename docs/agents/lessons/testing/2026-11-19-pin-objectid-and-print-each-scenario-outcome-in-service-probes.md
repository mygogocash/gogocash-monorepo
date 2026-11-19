# Pin ObjectId, fake only Date, and print scenario outcomes in old-vs-new service probes

- Lesson: In an old-versus-new service parity probe, pin `Types.ObjectId` (`PROCESS_UNIQUE` and `index`), fake only `Date`, compare canonical EJSON of every row plus a transaction-marked command log, and print each scenario outcome.
- Why: An all-error run also "matches" between old and new; printing the outcome column in `#6803` proved the 113 scenarios reached real answers, 4xx, `CastError`s, duplicates, and refusals.
- Source: #6803 (6803-d029c76)

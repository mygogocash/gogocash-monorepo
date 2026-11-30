# A recorded step sets its clock before its seed

- Lesson: Each recorded step is its own test. It restores `process.env` before it seeds, and it freezes the clock before the first insert. Run the step with `-t` and its exact name to prove it does not need the step before it.
- Why: A shared test kept a flag and a clock set by an earlier step, and the seed then stamped `createdAt` from that leftover clock. Alone, the step did not record the branch it named.
- Source: #6901

# A session on a read is proved by a competitor that writes between the read and the write

- Lesson: A `.session(session)` on the read that opens a transaction changes no answer when nothing else writes. To record it, run a competitor write on the same field between the read and the save: with the session the save conflicts, the transaction runs again and the audit row names the new old value; without it the read is stale and the audit row names the old one. The recording also carries the abort and the second attempt.
- Why: The plan and tier updates survived with the session dropped from the read until a step changed the price from a second connection just before the save (`beforeRun` on `findByIdAndUpdate`); the audit summaries then read `price 777 -> 99` and `price 777 -> 25`. The tier delete's count shows the same rerun in its commands, but both versions answer 409, so there the commands carry the proof.
- Source: #6402 Part 20

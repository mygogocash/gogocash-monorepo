# A value every recording writes the same way is pinned by nothing; give the write a case with another value

- Lesson: For each value a money or hold write sets from its input, grep the recordings' commands for every value it took. If they all share one value, add a contract case on both stores where the input differs from it, read the stored value back, and then check the answer the value drives (the purchase hold, the payout cap) through the real helper on the port.
- Why: On #6896 all 22 recordings that set `cap_currency` wrote "THB", so a mutant that always wrote THB (A13c) passed the contract, the replay with commands kept, and every unit test. A program stored in SGD with caps typed in USD then records THB, and the hold judges its purchases against the wrong caps. Fix round 1 added a USD case in dry-run and on.
- Source: #6896 (review H2, fix round 1)

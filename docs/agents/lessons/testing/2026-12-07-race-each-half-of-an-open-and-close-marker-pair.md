# Race each half of an open/close compare-and-set pair, and count a kill only by a contract answer on both legs

- Lesson: When a port has an open write and a close write guarded on the same marker, give each its own two-at-once case in the shared contract (both legs) and its own forced-conflict run on real MongoDB, even when the Plan lists a race for only one of them, and prove each with a check-then-write mutant that must fail a named contract case on the fake and on MongoDB; a mutant that only the fake leg's command pins catch is a contract survivor.
- Why: On #8032 the contract raced only `openMarker`, so a check-then-write `closeMarker` (K51) and both markers' writes without `_id` (K01, K02, whose decoys were stored after the target) passed every contract case on both legs and failed only a pin that binds this adapter's command shape, not the next store's.
- Source: #8032

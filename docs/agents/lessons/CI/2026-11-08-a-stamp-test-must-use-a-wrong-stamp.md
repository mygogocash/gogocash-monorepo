# A stamp test must use a wrong stamp, and the CI half of a ratchet needs its own test

- Lesson: When a ratchet agrees to growth only with a stamp, test a well-formed stamp for a different baseline (the one an earlier refusal printed, then one more finding) and expect a refusal with the file unchanged; a test that only replays each change's own printed stamp passes when any stamp agrees. Also run the check mode that CI calls against a fixture baseline with the ceiling one below and equal to its total, since the rewrite tests never reach it.
- Why: On the design-set ratchet, `raisedFor === stamp` changed to `raisedFor !== null` and a disabled check-mode ceiling both left every test green, so two growths could write the same stamp, merge with no conflict and leave main over its ceiling.
- Source: #5735 (PR #5751 review round 1: M-1, M-2)

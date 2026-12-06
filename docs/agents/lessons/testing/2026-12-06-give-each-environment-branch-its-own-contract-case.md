# Give each branch an environment switch opens its own contract case

- Lesson: when a port contract unsets an environment switch so it runs the same on every machine, give each branch the switch opens a case that sets it inside the test and restores it in a `finally` (on the real store when the fake cannot evaluate it), and make the call-shape pins pass the switch value explicitly. A pin that builds main's expected value with the same environment-reading helper sees the same unset value on both sides, so it cannot catch an adapter that drops the branch.
- Why: in #6405 Part 24 the adapter mutant that ignores `UPSIZE_MAX_CAP_ENFORCE_FROM` passed both legs with the date unset, as in CI, though production sets the date.
- Source: #6405 Part 24, PR B, fix round 2 (#7832, `withdraw-read.port.contract.ts`, both contract specs).

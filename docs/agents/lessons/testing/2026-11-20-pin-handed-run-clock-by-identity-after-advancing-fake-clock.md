# Pin a handed-off run clock by reference identity after moving the fake clock

- Lesson: When a service hands a helper the run's clock to stamp rows, advance the fake clock between steps and assert identity (`toBe` the `Date` received by a sibling hand-off in the same run) rather than `toEqual({ now: NOW })` under a frozen clock.
- Why: On #6817, mutant SV2 (giving the clawback a fresh `new Date()`) survived both columns while settle and sweep clocks pinned with `toBe` were killed.
- Source: #6817 (6817-dd462ee-firstpass)

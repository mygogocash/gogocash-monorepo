# Freeze the clock in a mocked suite whose input sits at a fixed future date

- Lesson: When a service checks a window against "now" (a start date must lie in the future), every suite that feeds it a fixed date must freeze the clock in its own `beforeEach` at an instant before that date and restore real timers in `afterEach`, even when every port is a jest mock. A freeze in a sibling suite of the same file does not reach it. Prove the freeze with a mutant that sets the frozen instant to the window's start: the success case must fail by the window check.
- Why: On #7970 the stand-in suite froze the clock at 15 Jul 2099, but the mocked-port suite in the same file passed `start_date` 1 Aug 2099 on the machine clock, so from that date `assertFutureWindow` would reject before any port call and the success case would fail for an unrelated reason (CodeRabbit, Major).
- Source: #7970

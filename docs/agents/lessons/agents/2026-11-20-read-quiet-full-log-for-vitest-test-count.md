# Read quiet's full log for the vitest test count

- Lesson: `quiet` prints vitest's `Test Files` line but omits its `Tests` line; open the full log path printed by `quiet` whenever you need the test count.
- Why: On #6814, the admin parity run via `quiet` showed `Test Files 1 passed (1)` and `Duration`, while the 33-test count appeared only in the full log.
- Source: #6814 (6814-efa804f-firstpass)

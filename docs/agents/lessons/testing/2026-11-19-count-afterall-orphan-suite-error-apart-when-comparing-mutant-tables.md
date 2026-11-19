# Split out the afterAll orphan suite failure when comparing recorded mutant tables

- Lesson: When comparing your mutant table counts against a builder table, separate the one `"Test suite failed to run"` `afterAll` orphan failure per failing recorded spec from its test failures.
- Why: Once any step fails in a recorded spec, Jest adds one `afterAll` orphan failure for that suite, making every recorded column read +1 against `#6810` Table 2 until split out.
- Source: #6810 (6810-99b5be0)

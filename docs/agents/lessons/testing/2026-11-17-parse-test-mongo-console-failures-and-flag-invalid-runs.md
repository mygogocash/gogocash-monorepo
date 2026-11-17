# Parse test:mongo console failure blocks and treat invalid suites as non-kills

- Lesson: A mutant harness over `npm run test:mongo` must parse failing test titles from Jest console failure blocks (starting with the bullet character) and their first `> N |` frame, and must classify `Test suite failed to run` and `less than required minimum` as invalid runs, not kills.
- Why: `test:mongo` deletes its JSON report along with its temporary data folder after each run, leaving only the console log in `#6650` and `#6663`.
- Source: #6650, #6663

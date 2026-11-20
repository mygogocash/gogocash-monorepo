# Check MongoDB spec and test counts against findMongoSpecs and test:mongo's ran line

- Lesson: Verify a PR's 'N MongoDB specs, M tests' claim by importing `findMongoSpecs` from `scripts/mongo-test-replset.mjs` (`main()` is guarded) and comparing the spec list and `[mongo-test] every spec file ran a test: M ran` against the PR body.
- Why: On #6817, the PR body claimed 30 specs, 31 suites, and 696 tests where the head actually had 28 specs, 29 suites, and 646 tests.
- Source: #6817 (6817-dd462ee-firstpass)

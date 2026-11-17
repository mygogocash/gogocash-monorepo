# A store-neutral contract pins every write it promises

- Lesson: a store-neutral port contract must itself pin each write's row scoping, its audit fields and its caps. Unit specs and recordings bind only today's adapter, not a later Postgres one.
- Why: in #6665, six mutants passed the contract and were caught only by the Mongo-specific suites.
- Source: #6665

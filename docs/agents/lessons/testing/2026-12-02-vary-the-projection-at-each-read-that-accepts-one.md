# Vary the projection at each read that accepts one

- Lesson: Test a caller-selected projection with both the production field list and an ID-only read. Seed values for every field in the wide projection and check the entire row in both cases.
- Why: The claimed and refresh programme reads in #7378 could each hardcode the test projection and pass both store contracts. A wide fixture exercises the fields used for commercial history, fee flags, and cap checks, while the ID-only result proves that the read respects a narrower caller request.
- Source: #7378, first-pass review M2

# Give each fake-Jest scenario a clean spec beside the bad one

- Lesson: When a test feeds a runner a fake Jest report, run every scenario in which the runner should fault one spec file with two specs, one clean and one affected, and assert that the runner names only the affected one.
- Why: With a single spec, the runner's "no test ran" guard also fails the run, so a mutant that drops the specific check (a file missing from the report, a skipped file) still exits 1 and the test cannot tell; two such mutants survived #7143's first tests.
- Source: #7143 (`notes/reviews/7143-de525aa.md`, L1)

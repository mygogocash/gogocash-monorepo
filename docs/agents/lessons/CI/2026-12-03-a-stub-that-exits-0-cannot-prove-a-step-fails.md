# A stub that always exits 0 cannot prove a step fails

- Lesson: When a test runs a CI step against a stub of a scanner, also run it with the stub exiting the scanner's finding code (zizmor: 14) and assert that the step exits with it. A stub that only exits 0 passes a step that ends in `|| true`. A script run cannot see `continue-on-error`, so pin that out of the step and the job with a text check.
- Why: In #7439 Part A, appending `|| true` to the zizmor command still passed all three new tests, while the real step then exited 0 on a tree with two High findings.
- Source: #7439 Part A (review round 1, M2)

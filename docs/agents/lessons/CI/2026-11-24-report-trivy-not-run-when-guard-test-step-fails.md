# Report Trivy as not run when its workflow guard-test step fails

- Lesson: When `DevSecOps / trivy . filesystem` fails at its `node --test scripts/ci-workflows.test.mjs` step, report the Trivy scan as not run rather than passed.
- Why: On #6961's first pass, the guard-test failure happened before the Trivy scan step executed, yet the first-pass note read it as Trivy passing.
- Source: #6961 (`notes/reviews/6961-4dc061e.md`)

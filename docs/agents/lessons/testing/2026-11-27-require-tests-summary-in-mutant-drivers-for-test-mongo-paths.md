# Require a Tests summary line in mutant drivers and pass paths relative to apps/api

- Lesson: Pass spec paths relative to `apps/api` to `npm run test:mongo -w gogocash-api -- <path>`, and have mutant drivers fail closed unless each run prints a `Tests:` summary line rather than treating every nonzero exit as a kill.
- Why: Passing a repo-relative path to `test:mongo` on #6901 exited 1 in 0 s for all 22 runs, making every refused command look like a killed mutant.
- Source: #6901 (`notes/reviews/6901-6cf6c86.md`)

# Wire new *.test.mjs guards into an unconditional CI job and prove failure once

- Lesson: Wire every new `*.test.mjs` regression guard into an npm script run by an unconditional CI job (or hook), and prove the wiring by making it fail in CI once.
- Why: A regression guard that no npm script, CI job or hook runs protects nothing.
- Source: #6991 (`notes/reviews/6991-6e2ed34.md`)

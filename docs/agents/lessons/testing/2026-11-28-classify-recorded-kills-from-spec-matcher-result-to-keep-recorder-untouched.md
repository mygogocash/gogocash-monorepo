# Classify recorded-suite kills from the spec's matcherResult to keep the shared recorder untouched

- Lesson: Classify recorded-suite mutant kills from the spec side by catching the recorder error in the step wrapper, reading expected and actual objects from Jest's `matcherResult`, and re-comparing with `effects.commands` deleted from both sides.
- Why: Instrumenting only the PR's own spec keeps `recorded-service-call.ts` untouched and restores everything with a single `git checkout --`; `#6895` classified 35 runs cleanly this way.
- Source: #6895 (`notes/reviews/6895-6752301-mythos.md`)

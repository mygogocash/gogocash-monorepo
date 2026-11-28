# Write env-gated answer-only classifications via fs.writeSync(2, ...) to bypass stderr spies

- Lesson: In an env-gated answer-only classifier inside `recorded-service-call.ts`, write per-step classification lines with `fs.writeSync(2, ...)` and prove it inert with a gated baseline run.
- Why: Using `fs.writeSync(2, ...)` bypasses log-capture spies on `process.stderr.write` and classifies each mutant in a single run without copying recordings (`#7105`, 22 gated runs, 102 baseline `diff: none` lines).
- Source: #7105 (`notes/reviews/7105-3abd7ec.md`)

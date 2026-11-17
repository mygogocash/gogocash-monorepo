# Batch real-MongoDB mutants under one heavy1 hold

- Lesson: Queue a batch of real-MongoDB mutant runs under a single `heavy1` hold, and run non-heavy fake-store mutants and unit probes in separate APFS clones in parallel; print the wrapped command's own exit code because `heavy1` returns the wrapper's exit code.
- Why: On `#6665` round 2, one queued job waited 31 minutes behind `#6603`'s back-to-back quiet runs, whereas running all 8 real-MongoDB mutants under one hold finished in 45 seconds.
- Source: #6665 round 2

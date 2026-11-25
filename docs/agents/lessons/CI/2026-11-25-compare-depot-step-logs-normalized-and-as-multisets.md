# Compare Depot step logs with ANSI and timing stripped as multisets and in order

- Lesson: To prove a CI step change leaves a scanner's output unchanged, slice both Depot logs to the matching steps, strip ANSI codes, timestamps and durations, and compare lines both as multisets and in order.
- Why: `stdout` and `stderr` interleave differently across runs — on `#6997`, Trivy's `INFO` lines landed inside its Report Summary table.
- Source: #6997 (`notes/reviews/6997-7ddf9ae.md`)

# Print compact per-mutant summaries instead of piping batches through tail

- Lesson: In mutant loops, print a compact per-mutant summary (failed count, answer steps, text-only steps) rather than piping the whole output through `tail`.
- Why: Piping a batch through `tail` on #7091 truncated the passing control run at the top of the output, forcing the control and mutants S1-S2 to re-run.
- Source: #7091 (`notes/reviews/7091-3e830b6.md`)

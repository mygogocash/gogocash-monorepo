# State the class and severity of non-standard probe mutants before running them

- Lesson: When running a probe mutant outside the standard classes (such as a flag-gated multi-branch drop or an operator change), write its class and its severity-if-it-survives before running it, and report that in the verdict.
- Why: A survivor classed only after its result is observed cannot be distinguished from post-hoc grading; `#6906` fixed severity for `I1` and `A1` before running the batch.
- Source: #6906 (`notes/reviews/6906-af8e655-mythos.md`)

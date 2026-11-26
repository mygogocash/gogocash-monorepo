# Run existing targeted specs against surviving mutants before rating suite gaps

- Lesson: Before rating a mutant as a test-net hole, run existing targeted unit and Mongo specs against every survivor of the new suite to separate new-suite gaps from whole-suite gaps.
- Why: In #6895, 25 of 40 survivors were already caught by existing unit or Mongo specs while 14 (including A41, A42, B18, and returned-row fields) had no coverage anywhere.
- Source: #6895 (6895-796270f.md), 23 Nov 2026

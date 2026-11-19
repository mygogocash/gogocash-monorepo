# A mutant session's control counts skipped cases apart

- Lesson: When a mutant session stops on a control that did not "pass in full", count the suite's skipped cases (`numPendingTests`) apart from its passes: a control is whole when it fails nothing and its passes plus its skips equal its total. A contract that skips some cases on one store by design (the clawback on the fake) otherwise stops every session before its first mutant.
- Why: In #6403 Part 2b-2 the CI column's control read 325 of 330 (the 5 clawback cases skipped on the fake), and the session runner copied from #6403 Part 2b-1 stopped before any mutant ran. Counting skips apart, the same control passed and the column ran.
- Source: #6817 (#6403 Part 2b-2: the mutant session runner)

# Run a joint mutant when two layers both wrap raw duplicate errors

- Lesson: When two layers each normalize a raw duplicate error (such as an adapter's `rethrowInRun` and `TransactionPort.run`'s outer catch), removing one alone is invisible; run a joint mutant dropping both and list every catch site in the table.
- Why: In #6866, mutants K1 to K5 and K7 survived individually while joint mutant J1 died at step E444.
- Source: #6866 (6866-7b09f53.md), 23 Nov 2026

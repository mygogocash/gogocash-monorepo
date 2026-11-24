# Run guard-for-one-type-only mutants when one write expression serves two models

- Lesson: When one write expression serves two models selected by a request field, list which collection each guarded recorded command touches and run a "guard for one type only" mutant in normal mode too.
- Why: In #6846, all ten guarded Remove-flag steps were conversions, so dropping the guard for withdrawals passed 190 of 190 even with commands compared.
- Source: #6846 (6846-e2208cd-r4.md), 23 Nov 2026

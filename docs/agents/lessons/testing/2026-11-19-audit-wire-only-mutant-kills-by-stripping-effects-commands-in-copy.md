# Audit wire-only mutant kills by stripping effects.commands in a scratch copy

- Lesson: In a scratch copy, stub `commandLog.end()` to return `undefined`, strip `effects.commands` from recordings, and re-run mutants to identify kills that rely solely on wire command logs.
- Why: In `#6809`, 22 of 63 mutants died only on the wire command log and lacked decoy rows that a fake store or Postgres adapter would also be held to.
- Source: #6809 (6809-6855873)

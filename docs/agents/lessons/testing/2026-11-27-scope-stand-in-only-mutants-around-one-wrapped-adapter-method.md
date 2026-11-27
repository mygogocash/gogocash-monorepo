# Scope stand-in-only mutants with a method flag when the stand-in wraps the adapter

- Lesson: When the contract stand-in wraps the real adapter, apply a transform at one adapter call site to test both legs in one `test:mongo` run, or guard a stand-in-only mutant with a flag scoped around the target method call.
- Why: Allowed #6916 run 7 to grade `OVERLAP` per method (`count`, `list`, `group`, `probe`) without altering the other methods.
- Source: #6916 (`notes/reviews/6916-e3a1b5e.md`)

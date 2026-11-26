# Prove a surviving widening with a scratch probe over fake models and real users

- Lesson: To prove a surviving filter widening is not equivalent and that a proposed row kills it, put a scratch probe spec in the tree that runs the head adapter over the fake models and a real `users` collection, run it unmutated and under each mutant via `session.mjs`, and run `main`'s service from `git show origin/main` over the same rows.
- Why: In #6856 re-check 3, 13 `session.mjs` jobs in 14 seconds proved all 12 own mutants on both stores and verified the proposed fix rows against `main`'s service.
- Source: #6856 (6856-4572e8d-r3.md), 23 Nov 2026

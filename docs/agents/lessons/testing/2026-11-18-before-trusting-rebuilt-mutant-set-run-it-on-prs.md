# Before trusting a rebuilt mutant set, run it on the PR's base (old test, old workflow)

- Lesson: Before trusting a rebuilt mutant set, run it on the PR's base (old test, old workflow): it must reproduce the previous review's killed and survived mutants and their assertion lines.
- Why: On #6724 my E1 to E15 matched #6699's table line for line (B1 :3278 to E14 :3297), so the "all killed now" result is real.
- Source: #6724 ([6724-6caf8b0])

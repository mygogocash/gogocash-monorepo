# Clone a scratch tree before the mutant sweep starts

- Lesson: Clone a scratch tree before a mutant sweep starts, or clone from a fresh `git archive`. A `cp -c -R` taken while a sweep is editing that tree copies the sweep's uncommitted edits.
- Why: On #6846 a probe tree copied an answer-only harness edit a live sweep had applied, so 12 jobs went INVALID ("matched 0 times"); `diff -rq` against a fresh `git archive` showed it.
- Source: #6846 (live clone), 21 Nov 2026

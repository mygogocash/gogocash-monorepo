# Seed large fixtures in prepare rather than inside run

- Lesson: Seed large fixtures in the recorded step's `prepare` callback rather than inside `run`, because inserts inside `run` are recorded as service effects.
- Why: In #6893, steps 29 and 30 seeded inside `run` and recorded 501 inserts each, accounting for 801 KB of the 932 KB recording set.
- Source: #6893 (6893-1052c0b.md), 23 Nov 2026

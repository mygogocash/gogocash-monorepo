# Store a date as a number to show an `instanceof Date` clause alone

- Lesson: When a guard checks `x instanceof Date` and later compares `x < y`, a step that stores `x` as text fails both clauses, so dropping the `instanceof` clause changes no answer. Store `x` as a number of milliseconds instead: `<` reads a Date as its number, the comparison passes, and only the `instanceof` clause refuses. Keep the text step too (it is the realistic legacy row), but cite the number step for the clause.
- Why: In #6403 Part 5's recordings of `allowlisted`, the three mutants that dropped `window_start_at`, `window_end_exclusive_at` and `arrival_grace_end_at instanceof Date` passed every step that stored the date as text or left it out; steps 32b to 32d store each as a number, and each drop now fails its step by an answer (a `toISOString` of a number throws).
- Source: #6403 (Part 5, PR A)

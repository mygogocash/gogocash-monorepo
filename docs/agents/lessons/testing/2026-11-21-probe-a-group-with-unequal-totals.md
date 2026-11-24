# Probe a $group with unequal totals

- Lesson: Probe a suspected nondeterministic `$group` with groups of different totals (3 against 1), over many repeats on one server and across server starts.
- Why: On #6843 a first catalogue probe seeded 2 against 2 and printed total=2 on every run, hiding the flip.
- Source: #6843 ($group totals), 21 Nov 2026

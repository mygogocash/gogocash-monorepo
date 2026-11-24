# Kill a negated status check with one row per value and a one-value mutant

- Lesson: A status check written as `!== 'active'` needs one row per non-active value, and after the arm-coverage check a one-value mutant (`=== 'retired'`).
- Why: On #6832 the Involve inactive branch had arm coverage and no `purging` row, and the one-value mutant survived 576 tests.
- Source: #6832 (inactive status), 21 Nov 2026

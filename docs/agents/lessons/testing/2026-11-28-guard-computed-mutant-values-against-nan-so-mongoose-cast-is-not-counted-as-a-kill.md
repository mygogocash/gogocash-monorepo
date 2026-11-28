# Guard computed mutant values against NaN so Mongoose CastError is not counted as a kill

- Lesson: Check `typeof value === 'number'` and exclude `NaN` in computed mutant values before counting a test failure as a mutant kill.
- Why: On `#6929`, mutant `M12` produced `NaN`, which failed two MongoDB contract cases via Mongoose's `CastError` while the fake stored `NaN`—a cast failure rather than a test kill.
- Source: #6929 (`notes/reviews/6929-a1ce6b4.md`)

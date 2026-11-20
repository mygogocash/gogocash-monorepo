# Grep escaped exact JSON with a known-hit control when auditing main recordings

- Lesson: To prove `main`'s recordings never held a command, `git grep -F` its escaped `exact` JSON string and run the same search on a known hit as a positive control.
- Why: On #6822, an unescaped `"aggregate":"conversions"` search found 0 files, a false negative (the `exact` log escapes quotes); its escaped form found 121 main recordings from other modules' aggregates, so neither search answered the question.
- Source: #6822 (6822-a23a4d6)

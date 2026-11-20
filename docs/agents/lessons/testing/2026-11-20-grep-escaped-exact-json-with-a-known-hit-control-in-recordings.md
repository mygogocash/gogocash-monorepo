# Grep escaped exact JSON with a known-hit control when auditing main recordings

- Lesson: To prove `main`'s recordings never held a command, `git grep -F` its escaped `exact` JSON string and run the same search on a known hit as a positive control.
- Why: On #6822, searching unescaped `"aggregate":"conversions"` returned 0 false-negative hits because the `exact` log escapes quotes, and escaping the fragment accurately matched 121 control recordings.
- Source: #6822 (6822-a23a4d6)

# Classify mutant kills by re-recording into an empty scratch folder and diffing sections

- Lesson: To separate answer-visible kills from command-log-only kills, re-run each mutant with `RECORD_RESPONSES=1` into an empty scratch recordings folder and diff section by section (output, rows, logs/warnings, alerts vs commands) with object keys sorted.
- Why: Section-by-section record diffs proved 14 of 59 kills on #6895, step 11's expired-window gate on #6901, and 4 of 53 kills on #6918 were command-log-only.
- Source: #6895, #6901, #6918 (6895-796270f.md, 6901-d421f7d.md, 6918-c413b75.md), 23 Nov 2026

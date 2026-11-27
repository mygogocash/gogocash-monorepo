# Send control command output to /dev/null rather than /tmp under no-removal orders

- Lesson: Send a control command's output to `/dev/null`, never to a named file under `/tmp`, when the brief allows no file but the verdict.
- Why: On #6916 run 8, oxlint control 2 wrote `/tmp/null-sink` (23,737 bytes), which could not be deleted under the no-removal order.
- Source: #6916 (`notes/reviews/6916-41dd9fd.md`)

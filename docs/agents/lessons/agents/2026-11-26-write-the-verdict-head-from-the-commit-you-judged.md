# Write the verdict HEAD from the commit you judged

- Lesson: Write the verdict's HEAD line from the commit you judged, not from the brief's template. `bin/board-render` flags a verdict HEAD that differs from the row.
- Why: #7034's delta brief still carried the previous round's commit on line 2, and the verdict copied it.
- Source: #7034 (`notes/reviews/7034-f436dc2-delta.md`)

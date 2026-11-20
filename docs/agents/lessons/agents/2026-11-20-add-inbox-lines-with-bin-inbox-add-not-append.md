# Add coordinator inbox lines with bin/inbox-add rather than >> append

- Lesson: Use `bin/inbox-add` to add inbox lines instead of appending with `>>`, because `>>` places entries at the end under `## Harvested` where the morning collector may skip them.
- Why: Inbox lines appended overnight on 19–20 Nov sat under `## Harvested` until manually moved on 20 Nov.
- Source: #6831 (coordinator notes, 20 Nov 2026)

# Update every count in the PR body in one pass when a fix round deletes files

- Lesson: Whenever a fix round deletes files, update every summary count across the entire PR body in one pass and keep the `Lessons learned` line current.
- Why: On #6813, the PR body said 78 lesson files at the top while stating 80 files and 44 skipped below, and omitted the `Lessons learned` line.
- Source: #6813 (6813-bebb189-r2)

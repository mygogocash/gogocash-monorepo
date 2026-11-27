# Check the merge body file before merge-nocard

- Lesson: `bin/merge-nocard` falls back to the repository's default squash message when `MERGE_BODY_FILE` names an empty or missing file. Check the file immediately before the merge, and check the merge commit's message immediately after.
- Why: #7031's second delta re-check found that an empty or missing body file is a silent fallback, not an error.
- Source: #7031 (`notes/reviews/7031-fd80e72-delta2.md`)

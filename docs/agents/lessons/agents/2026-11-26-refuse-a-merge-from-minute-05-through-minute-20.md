# Refuse a merge from minute 05 through minute 20

- Lesson: Do not merge from minute 05 through minute 20 of the hour. That window sits on the :17 preview promote. The check has to live in the merge tool, not only in the merger's routine.
- Why: #7016's merge session found the :21-to-:04 window only in the merger's routine. `merge-nocard` now refuses from :05 to :20 (exit 8) before it marks a pull request ready. `MERGE_WINDOW_NOW=MM` tests it.
- Source: #7016 (`notes/lessons-inbox.md`)

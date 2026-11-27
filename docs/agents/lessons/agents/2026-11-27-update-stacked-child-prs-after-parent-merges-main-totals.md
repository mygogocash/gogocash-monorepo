# Update a stacked child PR after its parent merges main totals

- Lesson: When stacked PR A merges `main` and regenerates totals (`call-sites` and `stage-1` totals), update stacked PR B right after PR A's update or wait to update PR B until PR A merges.
- Why: Both PRs carry regenerated totals files, so PR B goes dirty whenever PR A updates and CI stops building PR B's merge ref (#6891 after #6890).
- Source: #6891, #6890 (`notes/lessons-inbox.md`)

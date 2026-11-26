# Clear a conditional board hold when its condition is met

- Lesson: When a row's `blocked` text is conditional ("waits for #N to merge"), clear `blocked` in the same step that records the condition met. Before briefing a merge, run `bin/row-hold <pr>`.
- Why: #7018's first merge session stopped on a `blocked` line five hours after #7008 had merged. `row-hold` refuses every merge on that row until the text is cleared.
- Source: #7018, #7008 (`notes/lessons-inbox.md`)

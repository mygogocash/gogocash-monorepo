# A date-only From/To sent to the API is 07:00 in Bangkok, so a one-day filter finds nothing

- Lesson: Many admin list endpoints read `from` / `to` with `new Date(value)` and compare `$gte` / `$lte`. A bare `YYYY-MM-DD` from an `<input type="date">` becomes midnight UTC, which is 07:00 in Bangkok: From skips the first seven hours of its day, To stops at 07:00 of its day, and From = To keeps only events at exactly 07:00. When a page shows Bangkok days, send the first and last instant of each picked Bangkok day as full timestamps (`activityRangeQuery` in `apps/admin/src/redesign/platform-activity/activityModel.ts`), and use the same values for the export. The mock copies the API's reading, so an empty one-day filter on the preview is the same bug, not a mock gap.
- Why: Platform activity showed "No changes for these filters" for From 15/11 To 15/11 while three changes happened that day; the CSV export missed the same rows.
- Source: #6547

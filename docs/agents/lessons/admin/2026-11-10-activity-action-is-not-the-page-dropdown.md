# Activity action is not the page dropdown

- Lesson: `list_activity` search is at most 100 characters (`ADMIN_ACTIVITY_MAX_SEARCH_LENGTH`). The other WebMCP searches use `INPUT_LIMITS.search` (200). `action`, `actor_id` and `entity_id` are at most 200. Do not freeze `action` to `ACTIVITY_ACTION_FILTERS`: that dropdown is a subset, other callers share `GET /admin/activity`, and the CSV export DTO extends the list DTO. `via` is a display field, not a query. Reject an impossible calendar day in the tool. `new Date('2026-02-31')` rolls forward to 3 March, and the activity service accepts that.
- Why: Copying the dropdown or `INPUT_LIMITS.search` onto this route refuses a real code such as `wallet.adjusted`, or accepts a search the API already refuses. Tightening the list DTO also tightens the export. Trusting `new Date` lets a bad day query a different day.
- Source: #5708

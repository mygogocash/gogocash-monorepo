# The inbox switch boolean sits beside the summary block

- Lesson: `adminV2SummaryBlock` sends exactly `counts`, `totals`, `items`, and `asOf`. A page-specific boolean such as `in_app_enabled` goes beside `summary`, and both `summarizeThreads` and `summarizeThreadSearch` (including the empty-country return) must set it. `GET /admin/feature-status` already exposes `support_chat.enabled`, but it also returns every other switch and is only `@Roles('viewer')`, so it is wider than the inbox list.
- Why: Putting the boolean inside `summary` breaks the four-key invariant every summary route shares. Setting it on only one return path makes a searched count omit the switch the plain count just sent.
- Source: #4273 slice 1

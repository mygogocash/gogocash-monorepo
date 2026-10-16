## What

The approved Benefits and scoring page on the member page (`/withdraw/[id]`) has a Score history chart. It has a 3M / 6M / 1Y / All time filter and shows one point per month since the account opened.

The backend does not provide this:

- The admin chart draws `history.slice(-10)` from `GET /admin/credit-scores/:userId` and has no range filter.
- That endpoint returns only `{ user, breakdown }`. It has no `history` field. On the live API the chart always shows "No score history recorded for this user."
- The only history today is 12 fake monthly points from the admin's mock data.
- No endpoint returns score points for a date range.

The data to build the history already exists in `creditscoreaudits`. Each row stores `previous_score`, `new_score`, `previous_tier`, `new_tier`, `change_type` and `createdAt`. A row is written when an admin overrides a score, or when the member's rating is recomputed on `GET /user/rating` and the score or tier changes.

The design needs this endpoint:

`GET /admin/credit-scores/:userId/history?from=YYYY-MM&to=YYYY-MM`

Example response:

```json
{
  "userId": "665f0c0ffee0000000000001",
  "from": "2026-04",
  "to": "2026-09",
  "accountOpenedMonth": "2026-02",
  "points": [
    { "month": "2026-04", "score": 310, "tier": "silver", "recorded": true },
    { "month": "2026-05", "score": 310, "tier": "silver", "recorded": false },
    { "month": "2026-06", "score": 355, "tier": "silver", "recorded": true }
  ]
}
```

## Why it matters

- Admins see no score history for any real member. They cannot tell whether a score rose or fell before they approve a withdrawal or an override.
- Even the mock view stops at 10 points. "1Y" and "All time" cannot be shown.
- The panel looks finished in mock mode. That hides the fact that the live API sends nothing.

## Proposed change

1. API: add `GET /admin/credit-scores/:userId/history` to `CreditScoresController`. Give it `@Roles('viewer')`, and check the user exists and is in scope the same way `getAudit` does.
2. Validate `from` and `to` as `YYYY-MM` in a DTO. Default `from` to the account-open month and `to` to the current month. Clamp `from` to the account-open month. Return 400 when `from` is after `to`, a value is malformed, or the range is longer than 120 months.
3. Build one point per month, using month boundaries in Asia/Bangkok. A month's point is the `new_score` and `new_tier` of the last audit row on or before the end of that month. Set `recorded` to true if a row landed in that month. Otherwise carry the last value forward with `recorded: false`. Months before the first audit row use that row's `previous_score` and `previous_tier`. A member with no audit rows gets their stored `credit_score` and `credit_tier` for every month.
4. Read with two small queries on `creditscoreaudits`: the last row before `from`, and the rows inside the range. Project only the score, tier and `createdAt` fields. The existing `user_id` index is enough, so no migration is needed.
5. Admin: add `getCreditScoreHistory(userId, { from, to })` to `adminModulesApi.ts`. In `UserScoringPanel`, replace `history.slice(-10)` with a 3M / 6M / 1Y / All time control. Use the default range from the approved design. Put the range in the React Query key. "All time" leaves out `from`.
6. Admin chart: label months with `formatMonthYear`. Drop `interval={0}` (or thin the ticks) so a long range stays readable.
7. Mock mode: serve the same route and response shape from `mockAdminFeatures.ts`.
8. Regenerate the route manifest with `npm run audit:route-manifest` in `apps/api`.

Out of scope: a monthly snapshot job. History reflects recorded changes only. If a member never opens their rating page, their line stays flat until an admin override or a recompute writes a row. Also out of scope: fixing the other fields of the detail response (`currentScore`, `tier`, `factors`), which do not match the admin type either.

## Acceptance criteria

- [ ] `GET /admin/credit-scores/:userId/history?from=2026-04&to=2026-09` returns 6 points in month order, each with `month`, `score`, `tier` and `recorded`.
- [ ] Without `from`, the first point is the account-open month. Without `to`, the last point is the current month (Asia/Bangkok).
- [ ] A `from` earlier than account open is clamped. A `from` after `to`, a bad month such as `2026-13`, or a range over 120 months returns 400.
- [ ] A month with no audit row carries the previous score forward with `recorded: false`. Months before the first row use its `previous_score`.
- [ ] A member with no audit rows gets their stored `credit_score` for every month, all with `recorded: false`.
- [ ] A viewer can read the route. An out-of-scope market admin gets the same response as on `/audit`. An unknown user gets 404.
- [ ] The admin Score history shows 3M / 6M / 1Y / All time. Switching the filter fetches the matching range. `slice(-10)` is gone.
- [ ] All time with 24 or more points keeps month labels readable without overlap.
- [ ] Mock mode returns the same shape for the new route.
- [ ] The route manifest includes the new route. Service unit tests cover carry-forward, clamping and validation. An admin test covers the filter.

## Where to look

- `apps/admin/src/components/credit-score/UserScoringPanel.tsx:101` reads `detail.history`.
- `apps/admin/src/components/credit-score/UserScoringPanel.tsx:132-140` renders the Score history block (`history.slice(-10)` at :136).
- `apps/admin/src/components/credit-score/ScoreHistoryPlot.tsx:30-35` sets `interval={0}`, which labels every month.
- `apps/admin/src/lib/api/adminModulesApi.ts:309-320` has `getCreditScoreDetail`, which casts the raw response with no mapper.
- `apps/admin/src/types/adminModules.ts:5-14` has the `CreditScore.history` type.
- `apps/admin/src/lib/mockAdminFeatures.ts:53-63` builds the 12 fake monthly points.
- `apps/admin/src/lib/mockAdminFeatures.ts:844-848` is the mock detail route.
- `apps/api/src/admin/credit-scores/credit-scores.controller.ts:65-81` has the detail and audit routes.
- `apps/api/src/admin/credit-scores/credit-scores.service.ts:494-516`: `getUserDetail` returns `{ user, breakdown }` and no history.
- `apps/api/src/admin/credit-scores/credit-scores.service.ts:518-531`: `getAudit`, the scope-check pattern to copy.
- `apps/api/src/admin/credit-scores/credit-scores.service.ts:562-572` writes the audit row for a manual override.
- `apps/api/src/admin/credit-scores/credit-scores.service.ts:648-668` writes the `auto_recompute_on_read` audit row.
- `apps/api/src/admin/credit-scores/user-rating.controller.ts:21-24` is `GET /user/rating`, the lazy recompute writer.
- `apps/api/src/admin/credit-scores/schemas/credit-score-audit.schema.ts:6-34` has `timestamps: true` and the `user_id` index.
- `packages/api-contract/route-manifest.json:388-389` holds the existing detail and audit routes.
- `packages/db/ddl/draft/identity.sql:349` and `:381` define the Postgres `creditscoreaudits` table and its `user_id` index.

## Pre-existing

Not a regression. `getUserDetail` has returned `{ user, breakdown }` with no history since the API import (702d3426d, 2026-06-14). The 10-point admin chart dates from #70 (d3cf7b36d, 2026-06-21) and was moved into a lazy-loaded module in #2940. History has only ever come from mock data.

## Related

- #959 launched My Rating Score. It notes that scores are only saved on lazy recompute or an override, which limits how dense the history can be.
- #1426 redesigned the customer rating page. It covers the customer side, not admin history.
- #3009 is the Mongo to Postgres migration. The new read must work on `creditscoreaudits` after cutover.
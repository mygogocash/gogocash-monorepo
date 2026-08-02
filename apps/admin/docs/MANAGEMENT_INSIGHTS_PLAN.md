# GoGoCash Management Insights

The Platform Dashboard is a Founder + Operations decision surface backed by the
current `gogocash` MongoDB collections. Production fails closed when the real API
is unavailable; it never substitutes fixture data.

## Reading the dashboard

1. **Executive summary** — registered GoGoCash users, separate MyCashback legacy
   reach, quest schedule, commercial conversions, eligible THB GMV/payout,
   conversion approval, and pending withdrawals.
2. **Action center** — conservative, evidence-backed alerts for aged withdrawals,
   unknown statuses, meaningful conversion drops, catalog media gaps, and stale
   commercial ingestion.
3. **Performance** — first-party deeplink clicks and commercial conversion,
   GMV, and payout time series.
4. **Insights & analytics** — growth/reach, commercial performance, directional
   intent/rewards, catalog/withdrawal health, data confidence, and quest schedule.
5. **Recent activity** — operational conversion and withdrawal rows.

## Data contracts and limits

- `GET /admin/dashboard/insights?range=...` is the shared source for summary,
  action center, performance, and drill-down. React Query deduplicates consumers
  by range.
- MyCashback is a legacy reach count and is never added to registered GoGoCash
  users.
- Conversion counts span currencies. Financial totals include eligible THB
  statuses only; rejected, reversed, quarantined, and unknown statuses contribute
  no money.
- Deeplink clicks and favorites are directional intent signals. They are not an
  attributed click-to-conversion funnel because current conversions do not have
  reliable user attribution coverage.
- Favorite rankings are bounded to the selected window and use the
  `createdAt + offer_id` dashboard read index.
- Reward issuance counts only `type=add` point rows. Revocations (`type=remove`)
  are reported separately and never inflate issued points or unique earners.
- Catalog logo health accepts the same desktop, mobile, circle, and legacy
  fallback family used by public offer cards.
- Quest live/scheduled/ended values come from schedule dates. Quest engagement
  and attribution remain unavailable until real event analytics are connected.
- Additive insight blocks are optional in the Admin type during rolling deploys.
  The UI shows an explicit unavailable state when the older API is still active.

## Operational rollout

Dashboard read indexes are additive, non-unique, and dry-run by default:

```bash
npm run migrate:dashboard-indexes --workspace=gogocash-api
```

After reviewing the target database and dry-run report, use the script's explicit
`--apply` and target-confirmation arguments in a reviewed change window. The
migration covers conversion dates, user creation dates, withdrawals, deeplink
click dates, point creation/action fields, and favorite creation/offer fields.
It never changes provider identity indexes.

## Component map

- `src/app/(admin)/dashboard/page.tsx` — page composition.
- `src/components/ecommerce/ExecutiveSummary.tsx` — decision KPIs.
- `src/components/ecommerce/DashboardActionCenter.tsx` — evidence-backed actions.
- `src/components/ecommerce/StatisticsChart.tsx` — time-series performance.
- `src/components/ecommerce/DashboardInsightDetails.tsx` — compact drill-down.
- `src/components/ecommerce/RecentActivity.tsx` — latest operational rows.

Document version: 2.0. Last updated: 2026-07-27.

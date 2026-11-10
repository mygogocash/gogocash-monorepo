# In mock mode, the dashboard's charts and its money cards come from two fixture sets

- Lesson: In mock mode, `GET /admin/dashboard/insights` takes `statistics` and `growth` (the charts) from the classic builder's fixtures (`lib/dashboardInsightsBuilder.ts`, dated near today), and the money totals, currency lines, partners and brands from the Phase 4 fixtures (`lib/mockAdminV2MoneyHome.ts`). A window away from today can chart "No THB sales in this period" under a card with THB sales. Before you call that a page bug, check a window that holds the classic fixtures' days (This month), or check on the real API, where both come from one read.
- Why: A local check of page 10's custom range 15/09 to 31/10/2026 charted no sales under 840.00 THB of sales, while This month charted bars from the same read path.
- Source: #4274 (page 10 Custom range, 10 Nov 2026)

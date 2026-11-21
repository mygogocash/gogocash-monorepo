# Put dashboard sources on the admin CI filter

- Lesson: Add the files an admin contract-parity test reads, at least `apps/api/src/admin/dashboard/**`, to the `admin` filter in `.depot/workflows/ci.yml`, or run `adminV2MoneyHome.insights.contract-parity.test.ts` by hand for any PR that edits `dashboard.service.ts`.
- Why: On #6862 the filter is `apps/admin/**` only, so an apps/api-only edit skips all admin jobs although that test reads the service source as text.
- Source: #6862 (admin CI filter), 21 Nov 2026

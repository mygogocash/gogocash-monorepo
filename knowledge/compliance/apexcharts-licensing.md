---
type: Policy
title: ApexCharts licensing and ARR ceiling
description: ApexCharts v7 revenue-based licensing, $2M USD ceiling, ARR guardrails, and migration to TanStack Charts.
tags: [audience:internal, compliance]
timestamp: 2026-09-04T00:00:00Z
---

# ApexCharts licensing and ARR ceiling

## Licensing model

ApexCharts v7 (`apexcharts >= 7.0.0`) uses a revenue-based licensing structure:
- **Free**: Open-source usage is permitted for individuals and companies whose **annual gross revenue is less than $2,000,000 USD** (approximately 70,000,000 THB at standard exchange rates).
- **Commercial**: Requires purchasing an enterprise commercial license once an entity's annual gross revenue reaches or exceeds $2,000,000 USD.

## GoGoCash eligibility status

As of September 2026, GoGoCash's annualized run-rate (ARR) is well below the $2,000,000 USD threshold. The upgrade to ApexCharts v7 is fully compliant with the free licensing tier.

## Automated ARR guardrails

To prevent accidental compliance breaches as GoGoCash scales, an automated licensing guard is implemented at [`apps/admin/src/lib/licensing/apexcharts-license-guard.ts`](../../apps/admin/src/lib/licensing/apexcharts-license-guard.ts):

| Revenue threshold | Status | Operational action |
| --- | --- | --- |
| `< $1,500,000 USD` (< 75%) | `COMPLIANT` | Normal operations. |
| `>= $1,500,000 USD` (>= 75%) | `WARNING_APPROACHING_LIMIT` | Operational warning. Initiate technical migration plan to TanStack Charts. |
| `>= $1,800,000 USD` (>= 90%) | `CRITICAL_THRESHOLD` | Migration priority raised to P1 before ARR exceeds $2M USD limit. |
| `>= $2,000,000 USD` (100%) | `LIMIT_EXCEEDED_MIGRATION_REQUIRED` | Migration required immediately or purchase commercial enterprise license. |

## Migration path

When ARR approaches $1.5M USD, GoGoCash will migrate its admin dashboard charts away from ApexCharts to **TanStack Charts** (`@tanstack/react-charts`):
- **License**: TanStack Charts is 100% open source under the MIT license, with zero revenue limits or runtime royalties.
- **Ecosystem alignment**: GoGoCash already uses `@tanstack/react-query` and `@tanstack/react-table` across the admin app.
- **Scope**: ApexCharts is used exclusively in `apps/admin/src/components/ecommerce/StatisticsChart.tsx`. All other admin visualizations (e.g. executive analytics) already use Recharts or custom SVG.

## Release hygiene & patch script

- Root `.npmrc` enforces `min-release-age=7`. Releases younger than 7 days are quarantined.
- Upstream ApexCharts 7 completely rewrote stacked border-radius rendering (`Helpers.js`), deprecating `plotOptions.bar.borderRadiusWhenStacked`. The postinstall patch script (`apps/admin/scripts/patch-apexcharts-border-radius.mjs`) automatically skips v7+ while retaining backward-compatibility for v6.

## Related

[accuracy-and-migrations](../practice/accuracy-and-migrations.md), [security-baseline](../practice/security-baseline.md)

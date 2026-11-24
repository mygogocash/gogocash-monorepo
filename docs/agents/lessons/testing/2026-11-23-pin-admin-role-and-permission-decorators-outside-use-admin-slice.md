# Pin @Roles, permissions, and controller gates outside useAdminSlice

- Lesson: `useAdminSlice` overrides `AuthAdminGuard` and `RolesGuard` with an allow-all stub (`recorded-response.ts:371-377`), so pin role and permission decorators in a guard or controller test and add a non-HQ step for every route under a controller-level `requireHq` gate.
- Why: In #6893, mutants C05, C06, C07, and C17 survived in the slice, and C02/C03 on POST map and GET mapped survived because only GET unmapped had a non-HQ step.
- Source: #6893 (6893-1052c0b.md), 23 Nov 2026

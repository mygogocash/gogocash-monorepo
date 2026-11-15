# A new API route moves the counts in the route inventory test

- Lesson: Adding a controller route changes `src/audit/api-route-inventory.spec.ts`'s `inventory.counts` (`total`, `paths`, and the tier it lands in: `role_gated`, `authenticated` or `public`). Update the numbers in the same change, with a dated comment above the `expect` naming the route, its role and permission, and what it may do. Run that spec (`npm test -- src/audit/api-route-inventory.spec.ts`) right after adding a route instead of finding it in the full suite.
- Why: #6498 added `PATCH /admin/offer/{id}/upsize` (`support` + `brands:manage`); the full API run failed only on this spec (+1 path, +1 total, +1 role_gated).
- Source: #6498

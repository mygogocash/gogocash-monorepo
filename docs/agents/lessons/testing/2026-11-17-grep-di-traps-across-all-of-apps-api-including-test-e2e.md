# Grep DI traps across all of apps/api including apps/api/test e2e specs

- Lesson: Search for hand-provided services across `-- apps/api`, not only `'apps/api/src/**/*.spec.ts'`, because e2e specs directly inside `apps/api/test/` hand-provide services too and a pathspec like `'apps/api/test/**/*.ts'` without `:(glob)` misses files with no subfolder.
- Why: On `#6664`, an initial DI-trap grep under `src` returned nothing even though both policy e2e specs in `apps/api/test/` listed `PolicyIntegrityFenceService` by hand.
- Source: #6664

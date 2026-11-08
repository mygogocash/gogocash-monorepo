# A design-mix piece that is off still ships if the layout statically imports it

- Lesson: In `apps/admin/src/app/(admin)/layout.tsx`, load redesign-only chrome (`AdminFrame`, `CarriedToast`) through `next/dynamic`, never a top-level static `import`. Production and the Perf budgets admin check build with `NEXT_PUBLIC_ADMIN_DESIGN_MIX` empty (fail-closed classic); a static import still puts that module on every page's first-load JavaScript. After a reclaim, lower `perf-budgets.json` admin budgets by the gzip bytes won in the same PR.
- Why: Motion, the command palette and the kit Dialog rode in on the static `AdminFrame` import while the classic frame rendered, so shared sat near 328 KB and median near 376 KB; deferring the unused frame cut about 32 / 17 / 13 KB gzip on shared / median / heaviest without touching withdraw page logic.
- Source: admin perf-budget reclaim after #5803 / #5748 / #5811 (classic build still paid for the redesign frame)

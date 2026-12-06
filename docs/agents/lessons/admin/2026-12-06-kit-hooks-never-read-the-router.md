# A kit hook never reads the router

- Lesson: A hook in `apps/admin/src/redesign/ui/` that needs the current path reads `window.location.pathname` (behind `useSyncExternalStore` with a `false` server snapshot), never `usePathname()` from `next/navigation`. Many page tests mock `next/navigation` with only `useRouter` or `useSearchParams`, so a kit part that calls `usePathname()` breaks every page that draws it (155 tests in one run). Run the whole admin suite, not only `src/redesign/ui`, after changing a kit part that pages share.
- Why: `useRiseOnce` (motion-extras item B) first read `usePathname()`; the kit's own tests passed and 155 page tests failed with "No usePathname export is defined on the next/navigation mock".
- Source PR: the motion-extras item B PR (the owner's motion review, 6 Dec 2026).

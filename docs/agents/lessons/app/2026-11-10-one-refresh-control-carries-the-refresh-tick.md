# Give every page one RefreshControl, not one haptic per refresh hook

- Lesson: To make every pull to refresh play a haptic, wrap React Native's `RefreshControl` once (`@mobile/components/RefreshControl`) and guard its import. Do not add the haptic to `usePullToRefresh`.
- Why: The phone app has at least five sources of refresh handlers: `usePullToRefresh`, `usePublicCatalogPullToRefresh`, page-local `onPull` callbacks, a resource's `retry` passed straight in, and guide props. A haptic in one hook missed more than half the pages, while the control is the one element they all render. The wrapper also has to return `onRefresh()`'s result, because the spinner tests await it.
- Source: #6058 (10 Nov 2026); `apps/app/src/components/RefreshControl.tsx`, `refresh-control-import-guard.test.ts`

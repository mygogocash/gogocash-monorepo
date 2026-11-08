# The address lands a render after the click that wrote it: never judge state set in that click against it

- Lesson: State a click sets beside a history write (a picked row) renders once with the old `useSearchParams`, so forget such state only when the address changes, drop a stale `open` with `useAddressView`'s `dropRecord(id)` (not `replace({ open: null })`), and test that render with `lagAddress()` from `redesign/testing/addressHistory.ts`.
- Why: Next 16 applies `pushState`, `replaceState` and Back in `startTransition`; a check run on every render (or a stale-id effect) dropped the row or the newly opened `open=` in the app while every test, whose mock applied writes at once, stayed green.
- Source: #5782 review round 1 (M1, L1)

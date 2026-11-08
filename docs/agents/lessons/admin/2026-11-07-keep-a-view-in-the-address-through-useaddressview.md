# Keep a view in the address through `useAddressView`, and never hand `history.state` back to history

- Lesson: Write filters, page and an open record with the kit's `useAddressView` (`redesign/ui/useAddressView.ts`), and test the page with `next/navigation` mocked by `redesign/testing/addressHistory.ts`; if you call `history.pushState` or `replaceState` yourself, pass a new state object or `null`, never `window.history.state`.
- Why: Next 16 patches both calls to keep `useSearchParams` in step, but skips that step for a state that already carries its `__NA` mark, so passing `history.state` back moves the address while the page keeps drawing the old query.
- Source: card #5707 (S13)

# An address close must not unmount a pop-up while its write runs

- Lesson: When a pop-up's per-call `mutate` callbacks carry the done notice and the list read, and its record is in the address, keep the pop-up and its pinned row while the write runs even if Back closes the address. Read the run with `useIsMutating` on a shared `mutationKey`, skip the forget step while it is true, and forget the row in one close function that Close, Escape and the success path all call. Test Back while the write is pending, then a success and a refusal.
- Why: TanStack Query v5 runs per-call `mutate` callbacks only while the observer still has listeners (`hasListeners()` in `mutationObserver.ts`), so a Back that unmounted the pop-up lost the done notice and the list read of a Link that had landed.
- Source: #6229 review (L2)

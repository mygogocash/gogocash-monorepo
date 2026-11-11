# A test that fakes `setTimeout` drives the UI with `fireEvent`, never `user-event`

- Lesson: In an admin test that fakes `setTimeout` with `vi.useFakeTimers` (a debounce, a countdown), click, type and press keys with the synchronous `fireEvent`, and move the clock with `await act(async () => { await vi.advanceTimersByTimeAsync(ms); })`. Do not call `userEvent`, `findBy*` or `waitFor` while `setTimeout` is faked. Give an opener focus first (`act(() => button.focus())`, then `fireEvent.click`) so a dialog still has a control to return focus to.
- Why: Testing Library wraps every async utility, and `user-event` runs inside it, in an `asyncWrapper` that waits on a real `setTimeout(0)`; vitest's faked one never fires, so each test sat until its timeout. A 36-test file ran for over three minutes and printed nothing, which looked like an infinite loop in the code under test.
- Source: #5796 (slice 2b, CommandPalette.lookup.test.tsx)

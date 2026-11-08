# Lift `inert` in a layout effect's cleanup when a passive cleanup returns focus

- Lesson: When a part makes the page around it inert and another effect's cleanup hands focus back to a control in that page, lift the inert in a `useLayoutEffect` cleanup: React runs layout cleanups in the commit, before any passive cleanup, so the control is live when `focus()` runs. Take hold in a passive effect called after the effect that records the opener, so the opener is read before its subtree goes inert. happy-dom 21 refuses `focus()` inside `[inert]`, so a test that checks focus lands on the row after close goes red when the order is wrong.
- Why: The phone sheet (#5707 S10) makes the list inert while the DetailPanel's passive cleanup focuses the row that opened it; with both in passive cleanups the row stayed inert at focus time and focus fell to the body (mutant M2).
- Source: card #5707 (S10)

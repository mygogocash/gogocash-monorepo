# Check who already ticks before you add a haptic to a picker row

- Lesson: Play `segmentChange` in the control that knows which option is already on (`if (!selected) playHaptic("segmentChange")`), but first grep the callers' handlers for an existing `playHaptic("segmentChange")`; one UI path gets one seam, not two.
- Why: `PassGuide` plan rows and the shop-directory category chips feed handlers that already tick (`CustomerMembershipScreen`, `updateCategory`), so a row-level tick would have buzzed twice per tap, and the 60 ms throttle only hides that by luck; the Spend screens had the opposite fault, nine ticks with no re-select guard.
- Source: #6058 (10 Nov 2026); `apps/app/src/__tests__/picker-haptics-*.render.test.tsx`, `spend-haptic-moments.render.test.tsx`

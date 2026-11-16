# A pull-request body cannot hold a patch that must land first

- Lesson: The haptics task merged and reached production without the held withdraw opt-out the pull-request body said must land first or together, and `WithdrawGuide.tsx` on main had no haptic opt-outs.
- Why: Web `apps/app/src/lib/haptics.ts` is a no-op and only `haptics.native.ts` plays, so the double fire shows on phones after the next update, where Next, Confirm, withdraw, Understood, and Back to my wallet stack a press on `commit` or `refused`.
- Source: #6092

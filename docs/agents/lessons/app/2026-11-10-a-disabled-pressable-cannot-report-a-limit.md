# A disabled Pressable cannot report a limit

- Lesson: To play `stepLimit` when a stepper is at its end, keep the arrow pressable and mark it unavailable with `accessibilityState`; on the web keep the plain `disabled`, because react-native-web's `Pressable` overwrites a hand-passed `aria-disabled` with its own `disabled`.
- Why: `disabled` swallows the press before any handler runs, so the Spend date picker's next-month arrow could never report that it had hit the latest month, and dropping `disabled` on the web would have cost screen-reader and keyboard users the aria-disabled state and the tab-order exit for a haptic the web never plays.
- Source: #6058 (10 Nov 2026); `apps/app/src/components/SpendDatePicker.tsx`, `picker-haptics-stepper.render.test.tsx`

# Pair long-press copy with accessibilityActions so screen readers get the same affordance

- Lesson: Whenever an ID or code gains long-press to copy (`onLongPress` playing `longPressMenu`), always mirror the action into `accessibilityActions={[{ name: "copy", label: ... }]}` with `onAccessibilityAction`. Never rely on long-press gestures alone for copyable text or badges.
- Why: Screen reader users navigate by spoken elements and action rotors rather than timing-sensitive hold gestures. In React Native, custom actions exposed via `accessibilityActions` give VoiceOver and TalkBack direct access to copy without needing a separate focusable button or risking accidental activation. In masked rows, copying must send the raw identifier to the clipboard while leaving the masked state untouched in the UI.
- Source: #6058 (10 Nov 2026); `MaskedUserIdRow.tsx`, `CustomerWalletScreen.tsx`, `ShopV2CouponTicket.tsx`

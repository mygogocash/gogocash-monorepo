# The app's dock never fires `tabPress`: read the bar's press count, never focus

- Lesson: To make a tab screen react to "the member tapped me in the bottom bar" (reset a sub-tab, jump to the top), read `useBottomNavPressCount(routeId)` from `src/navigation/bottomNavPress.ts` and act when the count moves; never use a navigator `tabPress` listener, and never reset on `focus`.
- Why: The (tabs) navigator's own tab bar is hidden and `CustomerMobileBottomNav` moves with `router.navigate`, so `tabPress` never fires; and Back from a page the screen opened (Quest's History, a shop) focuses it exactly as a bar tap does, so a focus reset would throw away the tab the member was on.
- Source: founder ask 8 Nov 2026 (Quest opens on Leaderboard, a bar tap returns to it); the hoisted dock is #2702

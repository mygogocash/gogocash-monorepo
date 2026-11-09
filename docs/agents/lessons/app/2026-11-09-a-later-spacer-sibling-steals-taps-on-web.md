# A spacer after a card that hangs over it takes the card's taps on the web

- Lesson: When a child hangs out of its parent with a negative margin and a later sibling reserves that room, give the sibling `pointerEvents: "none"`. On phone-width web, test a tap with `elementFromPoint` at the control's centre plus `page.touchscreen.tap`, never `locator.click()`.
- Why: react-native-web renders every View as `position: relative; z-index: 0`, so the later sibling paints over the hanging part and takes every tap there. The native app ignores the layout-only View, so it looks fine on a phone. Playwright's `locator.click()` scrolls the card's overflow box and clicks a spot a member cannot reach, so it passes while the bug is live.
- Source: #5923 (the Withdraw button on the Wallet and Profile money cards froze in the LINE mini app and on mobile web)

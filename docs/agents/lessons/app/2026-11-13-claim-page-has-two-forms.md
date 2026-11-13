# The missing-orders page has two claim forms: change both

- Lesson: `/missing-orders` renders the guided phone form (`MissingFillGuide`) below the desktop breakpoint when the design mix has `guideMissing` (production ships `EXPO_PUBLIC_DESIGN_MIX=all`), and the older wide form in `CustomerMissingOrdersScreen` everywhere else. Both share `handleSubmit`, but each draws its own receipt box and error line, so a change to what the member sees goes into both and gets a test on each.
- Why: Fixing only the drawn phone form leaves desktop members on the old copy, and the local preview without the mix shows the wide form, which hides the gap.
- Source: #3115 (claim form round 2: failed-send lines and the hidden receipt box, 13 Nov 2026)

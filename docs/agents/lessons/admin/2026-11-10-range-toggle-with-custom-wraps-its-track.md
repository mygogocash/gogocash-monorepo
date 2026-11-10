# The kit's RangeToggle with `custom` puts its track in a box of its own

- Lesson: Passing `custom` to the kit's `RangeToggle` wraps the radiogroup and its Custom range button in one flex-wrap `min-w-0` box. A page test that finds its row of controls as `radiogroup.parentElement` then gets the kit's box, not the row. Find the row by what it holds (walk up to the ancestor that contains the page's own button, such as Export) and pin every box in between too: it wraps, has `min-w-0`, and has no overflow class.
- Why: When page 10 adopted Custom range, its two narrow-screen layout tests failed on the extra box although the page still fit at 320px. Page 15 (CashFlow) takes the same prop.
- Source: #4274 (page 10 Custom range, 10 Nov 2026)

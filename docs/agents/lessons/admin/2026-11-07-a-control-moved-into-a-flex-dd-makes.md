# A control moved into a flex `dd` makes the `dd` as tall as the control: match the row's alignment

- Lesson: When a button or spacer moves inside a `dd` (to keep a `dl` axe-clean), the `dd` grows to the control's height (28px, 44px on phones). If the row grid centres its `dt`, give a one-line `dd` `items-center` too, and `items-start` only where the row itself starts at the top (a row with a sub line). Pin the class for each kind of row; happy-dom does no layout, so compare label and value tops in a real browser.
- Why: #5797 moved the member hub's Copy into the `dd` and kept `items-start`: every one-line value in Profile details and Referrals sat 4px above its label at 768 and 1280 (30 of 72 rows), and a 44px phone button would make it about 12px. The overlap probe passed; only an alignment probe saw it.
- Source: #5797 (card #5707, review round 1 M1)

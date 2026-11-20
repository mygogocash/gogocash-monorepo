# Put the home market non-first in a multi-market set in market-scoped contracts

- Lesson: A store-neutral contract for a market-scoped read needs a set containing the home market plus another named market with the home market not first (such as `['VN', 'TH']`).
- Why: On #6819, sets of `['TH']`, `['VN']`, and `['VN', 'SG']` let mutant `b08` (keeping only `[TH, null]`) survive all seven notification specs while only the shared helper's spec pinned it.
- Source: #6819 (6819-fb53cef-firstpass)

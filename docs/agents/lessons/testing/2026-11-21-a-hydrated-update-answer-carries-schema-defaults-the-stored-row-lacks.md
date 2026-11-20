# A hydrated update's answer carries schema defaults the stored row lacks

- Lesson: `findByIdAndUpdate(..., { returnDocument: 'after' })` answers a hydrated document, and Mongoose's hydration gives every path the stored row lacks its schema default (a path stored as null stays null), first in `toObject()`. So a port method that answers `toObject()` hands its caller fields the store does not hold. Say so in the port's JSDoc, and give the store-neutral contract a legacy row that asserts both sides: the answer has the defaults, the stored row has none. Check it before any database run with `Model.hydrate(row).toObject()`.
- Why: in `admin/search` the boost rule update answered `treatment: 'boost'`, `keywords: []`, `boost_weight: 1` and `is_active: true` for a legacy rule that stored none of them, and the route sent them. A Stage 2 adapter that reads the row back plain would drop them from the answer while every other contract test passed.
- Source: #6858 (#6402 Part 25b)

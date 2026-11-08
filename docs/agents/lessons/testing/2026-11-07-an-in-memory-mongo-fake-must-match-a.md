# An in-memory Mongo fake must match a scalar against an array field, as Mongo does

- Lesson: When a spec answers `find()` from in-memory documents, make its equality test treat an array value as "holds it" (`Array.isArray(value) ? value.some(...)`), and keep a test that reads a multikey field such as `order_number_keys` with a plain `{ field: 'KEY' }` filter.
- Why: A fake that compares `['LZD-555'] === 'LZD-555'` finds nothing, so a correct order-number read looks broken (or a broken one looks right when the test expects nothing); the palette lookup's first green run failed only on this.
- Source: card #5796 slice 2a

# Pin find key order only where it reaches the wire

- Lesson: A key-order change on a find or countDocuments filter is equivalent under Mongoose 9, because the cast rewrites the filter's top-level key order before the driver sends it. Pin key order on aggregate pipelines and projections, where it reaches the wire.
- Why: On #6835 `{ market, $and }` went out as `{ $and, market }`, so R3 passed all 819 tests while R3b (`$lookup` keys reordered) failed 77 recorded steps.
- Source: #6835 (Mongoose 9 cast), 21 Nov 2026

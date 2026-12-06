# Read the collection's indexes before trusting a tie decoy to pin a sort

- Lesson: Before trusting a tie decoy to pin a sort key, read the collection's indexes: an index that ends in `_id` already orders same-key ties by `_id`, so put the tie where that index cannot break it.
- Why: On #7136, M07 (the export sort's `_id` tie-break) passed the answer-only replay.
- Source: #7136 (`notes/reviews/7136-b3307a8.md`)

# Pin a multi-key sort comparator with an earlier-key loser and reverse-inserted ties

- Lesson: A multi-key sort comparator is pinned only when at least one row that wins on a later key loses on an earlier key and tied rows are inserted against the tie-break order.
- Why: On #6812, `sort=live_rate` kept passing with either the `live` key or the name tie-break removed until an inactive high-rate row and reversed ties were seeded.
- Source: #6812 (6812-ea2614e)

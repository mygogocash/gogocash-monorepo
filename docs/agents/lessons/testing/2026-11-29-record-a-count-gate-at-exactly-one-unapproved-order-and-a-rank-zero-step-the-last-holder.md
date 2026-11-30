# Record a count gate at exactly one unapproved order, and give a rank-zero step the last-ranked holder

- Lesson: Record a count gate at exactly one unapproved order, and give a rank-zero step the last-ranked holder.
- Why: The prize check was recorded at 0 and 4 unconfirmed orders, so `unconfirmedOrders <= 1` survived all 88 steps, and `.at(rank - 1)` survived because the top-ranked holder gets the same refusal at index -1 and at the wrap-around (#7127).
- Source: #7127 (`notes/reviews/7127-16cd86d5-firstpass.md`)

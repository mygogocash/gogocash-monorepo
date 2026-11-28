# Put a bound decoy inside the page the limit keeps

- Lesson: Place range-bound decoys inside a page that `limit` does not cut off, and give a sort's first key a newer row with a lower `_id` inside a full page.
- Why: On #6970, row 902 (`now + 1 ms`) sorted after the 500th row (leaving C72 alive), and step 27's newer-lower-id row sat in a 2-row page (leaving C73 alive).
- Source: #6970 (`notes/reviews/6970-72d2082.md`)

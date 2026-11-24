# Criteria insertion order keeps each call site's filter key order

- Lesson: When one port count or list serves call sites that built their filters in different key orders (the stats put `user_id` first, the list puts it last), let the adapter build the filter in the order the criteria object names its keys, have the service set them in the order it set the filter's, and pin `Object.keys(criteria)` per site in a CI service spec. Also compare each site's command as text with main's on MongoDB (`transactionCommandLog`).
- Why: The recordings compare parsed JSON, so they cannot see key order; a fixed builder would reorder one site silently. On #6402 Part 21 one `countDocuments(criteria, options)` serves four sites (two stats counts, the tier delete's count and the list's total) and sends main's filter at each, byte for byte.
- Source: #6402 Part 21

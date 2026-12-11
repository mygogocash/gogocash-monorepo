# Keep the source search with a cached open row

- Lesson: Store the held open row with its source search and whether this visit confirmed it. Discard it on omission only after a successful read for that search. Once confirmed, replace it only with a row confirmed on this visit. Test both a search during a pending revisit read and Edit and Save after typing through a stale cached search.
- Why: Remembering the source search keeps the Coupons panel open during a pending revisit read and lets a fresh omission from that search close it. Preserving a confirmed row through a stale cached search keeps a later panel edit from saving older values over the operator's own update.
- Source: #7173

# Mongoose writes $or first when casting a filter, so swapping $or key order is an equivalent mutant

- Lesson: Because Mongoose casts a filter and writes `$or` before sibling keys such as `_id` or `thread_id` regardless of the order the adapter lists them, treat an `$or` filter key-order swap as an equivalent mutant on the wire, and test a command-order probe with non-`$or` keys or with an option (`upsert`), a widened `$set`, `$lt`, or swapped `$or` branches.
- Why: On `#6717` and `#6753` (`K02`), swapping `$or` with `_id` or `thread_id` in the adapter produced identical wire bytes, whereas swapping non-`$or` thread-delete keys (`K01` on `#6753`) was caught by a probe that preserves key order.
- Source: #6717 ([6717-5f27377]), #6753 ([6753-c01e018])

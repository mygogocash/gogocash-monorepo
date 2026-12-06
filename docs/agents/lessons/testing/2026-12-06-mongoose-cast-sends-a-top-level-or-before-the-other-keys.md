# Mongoose's cast sends a top-level `$or` before the other keys

- Lesson: When a wire pin on real MongoDB checks a filter that has a top-level `$or`, take the key order from a recording of main or from the command monitor, not from the source. Mongoose's cast sends `$or` first, then the other keys, even when the source writes `{ user_id, $or }`. Keep a separate pin on the fake leg for the key order the adapter builds, because the fake keeps the filter as written.
- Why: On #6405 Part 25b the source builds the history filter as `{ user_id, $or }`. The first real-MongoDB wire pin expected that order and failed, because the command monitor showed `{"$or":[...],"user_id":...}`. Main's recording `withdraw-member-a/403-list-search-bank-any-case.json` has the same order, so the move changes nothing on the wire.
- Source: #6405 Part 25b (first PR)

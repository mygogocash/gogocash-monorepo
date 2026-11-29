# Mint an id from the bound instant when a read orders by id

- Lesson: An adapter that mints a row id uses the bound instant's Unix seconds as the first 8 hex characters, then 8 random bytes. That is the same shape as a MongoDB ObjectId, so a helper that reads rows ordered by id keeps an older fixture in front of every new row.
- Why: A random 12-byte id sorts before a fixture whose id starts with `64` about 40 percent of the time. Discover's contract harness orders `stored()` by `seq`, not by id. The mint still follows the store, so a later id-ordered read does not flake.
- Source: #7195

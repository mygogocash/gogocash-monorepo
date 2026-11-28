# Omit a null market and update the conflict with no WHERE

- Lesson: When MongoDB leaves `market` out, the Postgres row must omit a null rather than return one, or the two answers differ by that key. A partial unique index `WHERE market IS NOT NULL` allows several nulls and one row per market; pin both with inserts. `ON CONFLICT DO UPDATE` for a last-write-wins replace has no `WHERE`. Prove it by replacing with X, then Y, then X again and reading the third payload, with one row left. Parity asserts those expected stored rows on both stores before it compares port answers, so a pair of nulls cannot pass.
- Why: A returned `market: null` fails parity against the omitted MongoDB field. A `WHERE updated_at < EXCLUDED.updated_at` keeps the previous popups when the bound instant does not move forward, and an empty parity scenario passes while neither store was written.
- Source: #6410

# Seed affiliate mint reservation `_id` as string and assert write effects

- Lesson: When a Mongoose schema declares `_id` as `String`, seed reservations with a string hex (or the same string shape production uses), not a raw `ObjectId`. After every sweep write step, the `affiliate_mint_reservations` effect list must show the rows that moved; an empty effect with a non-zero `extended` count means the update filter never matched.
- Why: #6893 Part 3 PR A seeded `ObjectId` `_id`s on `affiliate_mint_reservations` while the schema is `String`. Mongoose cast the update filter to text, all three `$max` writes matched zero rows, and the recordings still showed `extended: 2`. Fix round 1 re-seeded string ids and re-recorded the write steps so effects carry updated rows.
- Source: #6893 review F1
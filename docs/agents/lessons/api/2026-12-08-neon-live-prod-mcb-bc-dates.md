# Live production `user_mycashbacks` & `email_otp_verifications` Postgres compatibility

- Lesson: Historical `usermycashbacks` and `emailotpverifications` production rows break naive B-tree unique/non-unique constraints and ISO-8601 timestamp casts:
  - Oversized legacy `email` strings (`6,694` B in `usermycashbacks`, `20,020` B in an expired `emailotpverifications` row) exceed B-tree's `2,704`-byte index tuple limit; use `USING hash (email)` on `user_mycashbacks_email_idx` and scope `uniq_email_otp_email` (plus its matching `ON CONFLICT (email) WHERE octet_length(email) <= 2048` clause) to bounded lengths.
  - Live Mongo `usermycashbacks.buyerId_1` is non-unique (`3,263` duplicate `buyerId` groups) and one legacy doc has `gender = 'Male'`.
  - Five legacy `usermycashbacks` rows store negative/zero-year JS `Date` values (likely repeated `-543` Buddhist-era offsets), whose `Date.prototype.toISOString()` outputs `"-001213-..."` and fails Postgres `timestamptz` (`22009`); format `utcYear <= 0` using proleptic `1 - utcYear` with a `" BC"` suffix (`YYYY-MM-DDTHH:mm:ss.sssZ BC`) and preserve `" BC"` in parity `to_char(...)` when `EXTRACT(YEAR FROM col AT TIME ZONE 'UTC') < 0`.
- Why: Without matching Postgres index/predicate definitions and proleptic BC formatting, full production copy aborts with `54000`, `23505`, `23514`, or `22009` and parity checksums drift on historical rows.
- Source: #6425 / #6434

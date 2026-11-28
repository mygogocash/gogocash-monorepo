# A primary-key null has no constraint name on the redacted error

- Lesson: Pin a null primary key by SQLSTATE 23502 and a null `constraint`. PostgreSQL records the column as a named NOT NULL (`fee_rates_id_not_null` in the catalog), but the driver leaves `constraint` empty and puts the column on `column`, which the test pool drops. Pin a case-sensitive id with a letter in it: `toUpperCase()` does not change an all-digit id, so the CHECK never sees a folded value and a prefix of that id can still equal the stored row.
- Why: The first fee_rates ids were 24 ones. The uppercase refusal stored the row, and the prefix lookup returned it, because the folded id was the same text. The null id failed with 23502 and no constraint name, not `fee_rates_pkey`.
- Source: #6420

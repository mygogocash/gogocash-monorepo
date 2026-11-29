# A schema spec pins format_type beside collation and NOT NULL

- Lesson: A PostgreSQL schema spec should assert `format_type(atttypid, atttypmod)` for every column in the same catalog row as collation, NOT NULL and default. A type-loosening mutant (bigint to numeric, integer to double precision, timestamptz to timestamp) then fails that list by an answer under both `TZ=UTC` and `TZ=Asia/Bangkok`. The drift snapshot also fails, and a fix round regenerates it, so it is not the pin.
- Why: #7219's first schema spec pinned collation and nullability only. Mutants that widened `offer_id`, `merchant_id`, `provider_status_code` and `lease_expires_at` passed it under UTC. The time mutant failed only under Bangkok, because `AT TIME ZONE 'UTC'` hides a `timestamp` when the session zone is UTC.
- Source: #7219

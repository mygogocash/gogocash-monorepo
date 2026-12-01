# A stand-in upsert infers its filter fields like the server

- Lesson: When a fake leg answers an upsert, build the inserted row from the filter's equalities the way MongoDB does, including those inside a top-level `$and`, and refuse a path matched twice with code 54. Seed contract fixtures with the key shape the service really sends.
- Why: The conversion lifecycle contract first upserted on a provider key that the immutable fields named again. Real MongoDB refused it (`path 'provider_account' is matched twice`, the known #6501 behavior on main), while a naive stand-in would have inserted it, so the fake leg would have passed a write the server refuses.
- Source: #6403 Part 9b, PR B

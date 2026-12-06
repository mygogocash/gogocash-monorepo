# Seed a stored array when a port takes over a MongoDB range query

- Lesson: When a port takes over a `$gte`/`$lt` read, add a contract case that seeds a stored array holding an in-range value and expect the raw array back on both stores. Make the stand-in's range match read arrays as MongoDB does (an element in range matches; each bound may be met by a different element), and keep the decoy arrays wholly out of range so sort order stays unambiguous.
- Why: In #6403 Part 7b-1 the stand-in's range matcher compared scalars only, so a scalar-only adapter that silently dropped such a row passed both contract legs and the recorded suite. The runtime quarantines that row as `invalid_conversion_observed_at`, and a nonzero quarantine count blocks apply, so a store that discards it changes the operator's refusal.
- Source: #6403 Part 7b-1, PR B, fix round 1 (first-pass FP-M1)

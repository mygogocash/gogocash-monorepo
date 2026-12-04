# Pin a refusal's "no read" half for every input class, on both legs

- Lesson: When a port promises to refuse before it reads, assert the refusal and the absence of a store call, once per input class the guard names: NaN, positive infinity and negative infinity for a finite-number guard, and the malformed id for an id that must be built before the read. Add a shared answer-level case that stores a row matching the refused value, so a weakened guard returns it.
- Why: In the claim tap read, replacing `Number.isFinite` with `Number.isNaN`, or reading with a synthetic id before the member id was rejected, passed every committed case on both legs. A NaN-only case cannot see infinity, and an answer-only rejection case cannot see the extra read. MongoDB casts and matches infinity, so only a stored infinite programme (shared case) and the command log (each leg) catch it.
- Source: #7412 (#6398 Part 9a, fix round 1)

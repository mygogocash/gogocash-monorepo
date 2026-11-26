# An off-edge clock must sit past half a bucket to pin Math.round

- Lesson: To pin which rounding a time bucket uses, run a step at an instant more than half a bucket past an edge (90 s into a 2-minute bucket), not only off the edge. At 30 s in, `Math.round` still gives the same bucket as `Math.floor`, so only `Math.ceil` is pinned. A per-step request clock, set after the seed and reset in `finally`, does this without moving the frozen instant, so no other recording changes.
- Why: In the #6894 fix round, step 65 at 90 s into the bucket killed both the `Math.ceil` and the `Math.round` mutant of the claim-key bucket. The same step at 30 s (the example in the 23 Nov lesson on off-edge clocks) killed `Math.ceil` and left `Math.round` alive.
- Source: #6894

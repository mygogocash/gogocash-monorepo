# Probe every seeded decoy with a call matching the target's other values

- Lesson: Ensure every seeded decoy in a contract has a probe that keeps the target's other values and hits only the decoy difference; remove or probe unused decoys.
- Why: #6931's `updateDraft` seeded scheduled `id(4)` at revision 2 with no probe asking for it, leaving it unexercised.
- Source: #6931 (`notes/reviews/6931-844068c.md`)

# Check if an in-memory-repeated DB filter can change the answer before requesting a decoy

- Lesson: A database filter that the service repeats in memory cannot have an answer-level decoy and dies only on the recorded command; check whether the answer can change before requesting a decoy row.
- Why: In #6893, mutants ML09, ML14, ML19–ML21, ML37, and ML38 were answer-equivalent, whereas RR22, RR26, RR27, ML17, ML18, and ML36 were not.
- Source: #6893 (6893-1052c0b.md), 23 Nov 2026

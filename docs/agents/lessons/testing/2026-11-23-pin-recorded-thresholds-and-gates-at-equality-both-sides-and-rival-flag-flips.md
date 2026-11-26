# Pin recorded gates and thresholds at equality, on both sides, and across rival flag flips

- Lesson: Give every recorded threshold an equality case and every gate a case on each side (such as 24 h and 24 h minus 1 ms, one old row per windowless channel, and a rival write flipping an env flag between check and re-check), flipping each comparison and gate once before finishing.
- Why: In #6894 (D02, D03, D05, D14, D15) and #6902 (B1, A14–A16, G1, G2), non-boundary fixtures let `<` vs `<=` and window/flag mutants pass every step.
- Source: #6894, #6902 (6894-51d0ba0.md, 6902-eba595d.md), 23 Nov 2026

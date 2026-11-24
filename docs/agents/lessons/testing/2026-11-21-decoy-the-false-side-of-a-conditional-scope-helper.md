# Decoy the false side of a conditional scope helper

- Lesson: When a scope helper adds a value only under a condition, give each port method a decoy for the condition's false side, and sweep a widened mutant per method beside the drops.
- Why: On #6856 a per-read sweep of 74 drops missed a fold widened to every set. That mutant passed the store-neutral contract and all 11 specs and 298 recordings.
- Source: #6856 (mergeMarketScope), 21 Nov 2026

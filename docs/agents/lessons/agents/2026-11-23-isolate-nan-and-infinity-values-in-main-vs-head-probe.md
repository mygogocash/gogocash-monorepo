# Isolate NaN and Infinity values in their own main-against-head probe scenario

- Lesson: In a main-against-head probe, put any input that poisons a numeric sum (such as `NaN`, `Infinity`, or decimal `NaN` text) in a scenario of its own. Otherwise every other value's contribution hides behind `NaN` on both sides and the comparison proves little.
- Why: In the #6862 review, the first text-number probe summed to `NaN` on both sides until `'NaN'`, `'Infinity'`, and `'1e400'` were moved out, letting the remaining texts sum to 1,126.85 per facet and be compared.
- Source: #6862 (6862-502d844.md), 23 Nov 2026

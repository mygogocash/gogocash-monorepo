# Pin JavaScript-enforced caps and slices with limit + 1 steps and boundary mutants

- Lesson: Add dedicated `limit + 1`, zero, negative, and slice-overflow steps (`limit=101`, `limit=0`, `page=-3`, 11 tracked lines) and mutate each JS cap upward and floor downward.
- Why: Clamps like `Math.min(100, ...)` or `slice(0, 10)` never show up in command logs at normal inputs, allowing `#6809` missing-orders and tracked-order clamps to survive 85 steps.
- Source: #6809 (6809-6855873)

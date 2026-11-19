# Pin equivalent lookup filters in adapter and fuzz command specs and drop arithmetic equivalents

- Lesson: When a mutant is behaviour-equivalent (such as a redundant offer lookup filter on an id join, or `Math.max(0, x)` alongside a non-negative count), pin the filter via exact-call adapter and fuzz command specs and exclude the arithmetic equivalent from the sweep.
- Why: No port contract can fail a behaviour-equivalent mutant; in `#6794`, `Z12` died only to the adapter spec and fuzz comparison while `Z20` was dropped as equivalent.
- Source: #6794 (6794-ceeb456)

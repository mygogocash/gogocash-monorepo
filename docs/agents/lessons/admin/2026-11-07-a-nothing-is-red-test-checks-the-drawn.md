# A "nothing is red" test checks the drawn danger classes, not only `aria-invalid`

- Lesson: When a test says no field is red on load, query `.border-ggc-danger, .ring-ggc-danger, .text-ggc-danger` as well as `[aria-invalid='true']`, and gate every red part of the form the same way (red only after a close, a change or leaving the field). A custom picker drawn as a `<button>`, such as Create brand's Countries, never carries `aria-invalid`.
- Why: The first P2-15 fix gated Brand name only. Its test checked `aria-invalid` and passed while Countries still loaded with a red border, ring and help line (review round 1 M1).
- Source: #5801 (card #5705, review round 1 M1)

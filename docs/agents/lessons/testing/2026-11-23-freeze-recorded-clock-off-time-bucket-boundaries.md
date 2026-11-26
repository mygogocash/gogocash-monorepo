# Freeze the recorded clock off time-bucket boundaries

- Lesson: Do not freeze a recorded instant on a time-bucket boundary (freeze off-edge, such as `05:00:30`), because `Math.floor`, `Math.ceil`, and `Math.round` return the same bucket there and leave rounding mutants unpinned.
- Why: In #6894, freezing `NOW` at `14955990 * 120000` ms let rounding mutants X01, X02, and X03 pass every step.
- Source: #6894 (6894-51d0ba0.md, 6894-9240450.md), 23 Nov 2026

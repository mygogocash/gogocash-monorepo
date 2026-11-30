# Check shared fixtures when mutating paired defaults

- Lesson: When paired defaults satisfy a shape CHECK together, verify fixture setup still reaches the assertion under a mutant that removes either default.
- Why: In #7216, either mutant made an ID-only seed fail in setup, which obscured the intended schema assertion.
- Source: #7216

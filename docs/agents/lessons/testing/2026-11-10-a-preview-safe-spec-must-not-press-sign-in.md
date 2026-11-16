# A preview-safe spec must not press Sign in

- Lesson: `scripts/ci-workflows.test.mjs` tripwires preview-safe specs: no Sign in click, no write methods, and no Shop Now or Paste and Go.
- Why: A spec that presses Sign in belongs outside `PREVIEW_SAFE_SPECS`.
- Source: #5990

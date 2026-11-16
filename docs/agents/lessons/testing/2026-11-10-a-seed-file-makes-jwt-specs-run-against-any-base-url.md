# A seed file makes JWT specs run against any base URL

- Lesson: A `.e2e/seed.json` in the repo root makes JWT specs run against any base URL, including preview.
- Why: Set `E2E_SEED_OUT` to a nonexistent file when pointing at preview.
- Source: #5990

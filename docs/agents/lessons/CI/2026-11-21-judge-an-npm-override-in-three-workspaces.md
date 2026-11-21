# Judge an npm override key shape in three workspaces

- Lesson: To judge an npm override key shape, build a 3-workspace scratch project (one pin below the fix, one patched pin, one next-major range) and run npm 12 `install --package-lock-only` once per key shape.
- Why: On #6840 a bare `effect` key turned a ^4.1.0 consumer into 3.22.4 marked only "deduped", with no invalid flag.
- Source: #6840 (override key shape), 21 Nov 2026

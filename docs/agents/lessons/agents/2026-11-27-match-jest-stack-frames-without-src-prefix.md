# Match Jest stack-frame paths relative to apps/api/src without a src/ prefix

- Lesson: When parsing Jest failure locations in `apps/api`, match on the file name rather than requiring `src/` in the stack frame path.
- Why: Jest prints frames relative to `apps/api/src` (such as `quest-task-engine/...`), so matching `src/` missed locations on #6921's first K16 runs.
- Source: #6921 (`notes/reviews/6921-33c4094.md`)

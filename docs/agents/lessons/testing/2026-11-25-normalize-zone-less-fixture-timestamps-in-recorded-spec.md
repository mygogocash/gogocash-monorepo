# Normalize zone-less fixture timestamps inside the recorded spec, not the shared fixture

- Lesson: Keep shared fixtures in their raw partner format and normalize zone-less timestamps inside the recorded spec's in-memory copy, because `process.env.TZ = 'UTC'` inside a Jest test file is inert and editing a shared fixture alters what existing unit specs feed the mapper.
- Why: In PR #6907, assigning `process.env.TZ = 'UTC'` at the top of `involve-xtra.recorded.mongo.spec.ts` did not reach Jest's process timezone, and editing `shopeextra-th.sample.json` to ISO UTC changed the input seen by `commissions-xtra-sync.service.spec.ts`.
- Source: #6907 (6907-0546433.md M8/L6, 25 Nov 2026)

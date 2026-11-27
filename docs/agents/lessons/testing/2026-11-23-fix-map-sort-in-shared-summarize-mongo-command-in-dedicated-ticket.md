# Fix Map sort handling in shared summarizeMongoCommand rather than per spec

- Lesson: Fix the driver `Map` sort handling centrally inside `summarizeMongoCommand` (`recorded-service-call.ts` `plain()`) rather than per spec, and re-record the affected folders in a dedicated ticket.
- Why: 257 recordings on `main` hold a filtered `find` with `"sort": {}` so a sort flip there never fails replay (#6901).
- Source: #6901 (6901-d421f7d.md), 23 Nov 2026

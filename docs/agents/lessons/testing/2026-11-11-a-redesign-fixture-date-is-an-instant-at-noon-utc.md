# A redesign fixture date is a full instant at 12:00 UTC

- Lesson: Write a dated fixture in a redesign test as a full instant at noon UTC (`"2026-10-14T12:00:00.000Z"`), never a date-only string (`"2026-10-14"` parses as midnight UTC) or an early-UTC-hour instant: the kit draws an instant in the viewer's own zone, and only noon reads as the same calendar day in Bangkok, UTC and Los Angeles. After adding or moving a dated fixture, run `TZ=America/Los_Angeles npx vitest run <file>`.
- Why: The Los Angeles pass of `npm run test:redesign:tz` had 10 tests in 7 files red on main (a day early: `28/09/2026` printed `27/09/2026`) while the UTC pass and a Bangkok laptop were green, so the CI step for that run could not be added. The API serves its Mongo dates as full ISO instants, so the date-only fixtures were also not the shape the server sends.
- Source: #5307 (C4, 11 Nov 2026)

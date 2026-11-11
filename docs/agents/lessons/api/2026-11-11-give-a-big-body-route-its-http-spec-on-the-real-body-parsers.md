# Build a big-body route's HTTP spec on `registerApiBodyParsers`, not Nest's default parser

- Lesson: A route that takes more than the global 256 KB widens its own parser (`problemReportJsonParser`: exact path and method, the admin forwarder secret, two parses at a time, and only when `PROBLEM_REPORT_LARGE_BODY` is exactly `1`), and its HTTP spec creates the app with `createNestApplication({ rawBody: true })` and calls `registerApiBodyParsers(app)` before `init`, then pins the exact cap, one byte over it, the neighbouring route at 256 KB, and the other spellings of the path.
- Why: Nest's default JSON limit is 100 KB, so a spec built on it answers 413 to the first real send and cannot tell a widened route from a narrow one. On the real parsers a PNG of exactly 2 MiB reached the service, one byte over was refused by it, and the same body to `PUT .../email` stayed 413.
- Source: #5710 (E4)

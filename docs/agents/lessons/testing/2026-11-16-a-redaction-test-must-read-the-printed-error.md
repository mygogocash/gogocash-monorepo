# A redaction test must read the printed error

- Lesson: Assert on util.inspect(error, { depth: 5 }) and capture all six log levels, or stdout and stderr. Spies on log, error, and warn miss instance debug and verbose.
- Why: console.error uses util.inspect, which prints own properties and cause. A new URL() TypeError has input equal to the whole URL, password included. A mutant that wrapped the URL error as { cause } survived tests that assert only message and stack. Nest 12 default levels include debug and verbose, the API sets none, and those methods write to process.stdout, so the full URL printed 16 times.
- Source: #6597

# Record an Involve order with its instant and stamp it only at the call

- Lesson: Keep the purchase time of a pulled or posted Involve order as a `Date` in the step's recorded call, and build Involve's zone-less local stamp (`stamp(date)`) only when the service is called, as the postback suite's `wire` does. A row built with the stamp records the machine's local time in its call. Replay every new recorded spec with `TZ=Asia/Bangkok`, `TZ=UTC` and `TZ=America/Los_Angeles`, not once.
- Why: The first pull recordings passed on the machine's own zone and failed in two others (20 and 15 steps in the first two tests), because the call part of each file held "2026-11-15 12:00:00". The re-recorded files pass in all four runs.
- Source: #6466 Part 2

# A recorded scan window must hold no daylight-saving change in any replay zone

- Lesson: When a command recording captures a window computed in local time (`from.setDate(from.getDate() - 30)`), freeze the clock at an instant whose window holds no daylight-saving change in any zone the recordings replay in (Bangkok, UTC and Los Angeles), or the recorded `$gte` differs by an hour in Los Angeles. Record in all three zones and compare the files' hashes before trusting the recording.
- Why: The purchase-point scan of #6401 Part 10b subtracts 30 calendar days in local time. A clock frozen on 15 Nov 2026 puts the window across the US change of 1 Nov, so Los Angeles would record `2026-10-16T04:00Z` where Bangkok and UTC record `05:00Z`. Freezing on 15 Dec gave the same 21-step file in all three zones (sha256 `1ec286c3...`), on main and on the moved code.
- Source: #6401 (Part 10b, `apps/api/src/tasks/tasks-part10b.commands.mongo.spec.ts`)

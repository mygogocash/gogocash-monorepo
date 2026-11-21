# A failure spy must not copy a call's options with JSON

- Lesson: `storeFailures` (`admin/member-activity/testing/recorded-effects.ts`) keeps the failed call's arguments with `JSON.parse(JSON.stringify(args))`. A write inside a transaction passes `{ session }` in its options, and the session is circular, so the spy throws `Converting circular structure to JSON` at the call and the step records that error instead of the store failure it names. For calls in a session, record only the filter (`args[0]`), and open every failure recording to check its log line names the injected error.
- Why: Two enforced create steps of the category routes (the epoch write and the key reservation, both in the fenced transaction) first recorded a 500 with the JSON error; the kit's own spy fixed them.
- Source: #6866 (#6402 Part 24c)

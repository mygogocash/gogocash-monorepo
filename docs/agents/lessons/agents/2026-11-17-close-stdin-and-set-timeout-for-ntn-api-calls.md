# Close stdin and set a timeout on ntn CLI calls

- Lesson: Run `ntn` CLI calls with stdin closed (`</dev/null`) and a hard timeout such as `perl -e 'alarm 60; exec @ARGV' ntn ...`, so a hung API GET does not stall the session.
- Why: On 17 Nov 2026, `ntn api` GET calls hung indefinitely whenever stdin stayed open, which became obvious when passing a query string.
- Source: #6705, coordinator notes, 17 Nov 2026

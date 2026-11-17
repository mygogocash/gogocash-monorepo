# Run timing-sensitive tests on a quiet machine

- Lesson: Run timing-sensitive tests (locks, leases, clocks, timeouts) on a quiet machine taking every test-lock slot; a failure or timeout seen only under parallel load is neither a pass nor a fail and must be rerun quiet.
- Why: When the shared test lock expanded from 1 to 3 parallel slots, concurrent load could flip timing tests, so timing runs now use quiet mode.
- Source: coordinator notes, 17 Nov 2026 (#6628 heavy1 quiet mode)

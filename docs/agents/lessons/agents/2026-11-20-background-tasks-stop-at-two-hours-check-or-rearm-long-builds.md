# Background tasks stop at 2 hours, so check or re-arm watchers on long builds

- Lesson: The harness stops any background task at its 2-hour maximum (7,200,000 ms), so `orca-launch` waiters cannot outlive longer builds; check the status file at each wake-up or re-arm a 30-minute Monitor, and never restart a task that hit the cap.
- Why: On 19 Nov 2026, the launch-and-wait for #6402 Part 4b was stopped at 2 hours while the builder was still pushing.
- Source: #6402 (Part 4b), coordinator notes, 19 Nov 2026

# Arm a waiter on the exact result file right after every Orca launch

- Lesson: Because Orca sessions send no completion notice, arm a waiter on the exact expected result file (`bin/wait-any <exact file>`) immediately after every Orca launch (or have `bin/orca-launch` start it).
- Why: On 19 Nov 2026, results from #6811, #6813, and #6812 round 2 sat unseen until the orchestrator asked.
- Source: #6811, #6812, #6813, coordinator notes, 19 Nov 2026

# Prove recorded spec isolation fixes by mutating the clear away

- Lesson: To prove a recorded spec's isolation fix, mutate the fix away (drop the per-step clear) and confirm only the affected steps fail; then mutate each behavior those re-recorded steps name and verify the route recordings kill it.
- Why: In `#6643`, older HTTP 500 recordings masked cloud-number mutants (`N10`, `N12`) until the steps were isolated and re-recorded cleanly.
- Source: #6643 round 2

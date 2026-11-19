# Detect Jest mutant kills under quiet from Tests: N failed, not bullet lines

- Lesson: In a mutation harness wrapping `quiet`, detect kills from the `Tests: N failed` summary line rather than Jest `● ` failure-name lines.
- Why: `quiet` prints no `● ` failure lines for Jest runs, so a bullet-keyed detector in `#6806` labeled all 25 kills as `SURVIVED` (`named=0` beside `4 failed`).
- Source: #6806 (6806-225b04e-firstpass)

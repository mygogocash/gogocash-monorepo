# Measure cost with CPU time and call counts

- Lesson: On a shared machine, measure per-call cost with `process.cpuUsage()` and prove a bound with a call-count spec. Keep any wall-clock assertion at a wide margin.
- Why: While fixing #5143 on 11 Nov 2026, the same 256 KB request took 0.33 s and then 2.6 s because other jest runs held the load average at 128 to 140. A comment that said 8.5 ms per KB was already wrong by 3x because it used a typical value, not the worst shape.
- Source: #5143

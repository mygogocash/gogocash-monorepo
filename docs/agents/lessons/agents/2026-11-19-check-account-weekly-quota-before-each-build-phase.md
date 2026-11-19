# Check a nearly full account weekly percentage before each phase of a build

- Lesson: Check a nearly full account weekly quota percentage before each new phase of a build, not only at initial launch, and move the work while there is still room below the stop threshold.
- Why: Starting `it@` at 88% against a 94% stop rule rose to 92% and then 96% (1 point into the 5% reserve) when pushing `#6807`: the flaky-test fix (whose analysis and push phase after the heavy-slot wait used points, while the wait used nothing) spent about 4 points, and a resumed stale session spent another 4.
- Source: #6807, coordinator notes, 19 Nov 2026

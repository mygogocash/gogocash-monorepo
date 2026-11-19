# Check a nearly full account weekly percentage before each phase of a build

- Lesson: Check a nearly full account weekly quota percentage before each new phase of a build, not only at initial launch, and move the work to another account while there is still room below the stop threshold.
- Why: Starting `it@` at 88% against a 94% stop rule rose to 92% and then 96% (1 point into the 5% reserve) when pushing `#6807` because the analysis and push phases after the `heavy1` wait plus a resumed stale session each spent about 4 points.
- Source: #6807, coordinator notes, 19 Nov 2026

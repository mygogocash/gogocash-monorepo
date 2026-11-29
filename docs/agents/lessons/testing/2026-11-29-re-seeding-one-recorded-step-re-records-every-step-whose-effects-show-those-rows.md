# Re-seeding one recorded step re-records every step whose effects show those rows

- Lesson: Before re-seeding one recorded step, find every step that calls the same seed helper (`seedGoGoPass` serves steps 23, 25 and 26 of `user-small-services`). Re-record each step whose recorded effects show the changed rows, prove the other files byte-identical by blob hash, and name the extra steps in the PR body.
- Why: The #6419 Part 4a stop named only step 23 as seeding one member's three permits, which `uniq_gogopass_permit_user` refuses. Step 25 recorded the same three permit rows, so no seed the fence accepts could keep its file. Step 26 shares the seed but records no rows, so its file stayed identical. A brief that keeps every other recording unchanged cannot hold when two steps share one seed production cannot hold.
- Source: #6419 (Part 4a prerequisite fixtures; the #6399 Part 6 seeds from #6663)

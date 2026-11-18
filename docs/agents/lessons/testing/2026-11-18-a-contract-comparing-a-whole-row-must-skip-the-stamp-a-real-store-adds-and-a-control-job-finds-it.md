# A contract that compares a whole stored row must skip the stamp a real store adds, and the unmutated control job is what shows it

- Lesson: Mongoose appends `$set: { updatedAt }` to every update, an update pipeline included, so a coupon the port raised comes back with a new `updatedAt` on real MongoDB and none on an in-memory fake. A contract test that compares a whole stored row after a write (the decoy "another coupon is left as it was") must drop `updatedAt` before it compares, or it passes on the fake and fails on the server. Run the mutation session's unmutated control job against the FINAL tree before counting kills: it failed 1 of 385 tests, which was my own new test, and every mutant job would have counted that failure as a kill.
- Why: #6463 Part 14, `raiseQuantityUsed leaves the other coupons as they were`: written and run on the fake only, then failed on MongoDB in the control job of the first sweep.
- Source: #6463 Part 14

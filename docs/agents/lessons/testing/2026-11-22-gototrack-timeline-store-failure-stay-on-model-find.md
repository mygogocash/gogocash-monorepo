# Keep timeline store-failure recorded steps on the model find hook

- Lesson: After a service moves behind `GototrackPort`, do not rewrite recorded step 35 to spy `MongoGototrackAdapter.prototype.listMemberDetections`. Make `listMemberDetections` / `listMemberActivations` return the lazy Mongoose Query (no `async`, no `await`, no `.exec()`), so `storeDown(..., 'find', ...)` still throws synchronously on the same path as pre-port code and stops `Promise.all` before the sibling find, and leave PR A's recording JSON untouched.
- Why: #6891 F1 - editing step 35 broke the replay of PR A's suite on the port head (39 of 40 then). With PR A's spec unedited and the lazy Query, the suite replays all 90 steps at PR A's head 4a1d7a8037 in three zones, and a re-check mutant that made `listMemberDetections` async failed steps 35 and 87.
- Source: #6891 fix rounds 1 and 2

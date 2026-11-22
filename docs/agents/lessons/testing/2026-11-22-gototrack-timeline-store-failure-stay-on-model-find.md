# Keep timeline store-failure recorded steps on the model find hook

- Lesson: After a service moves behind `GototrackPort`, do not rewrite recorded step 35 to spy `MongoGototrackAdapter.prototype.listMemberDetections`. Make `listMemberDetections` / `listMemberActivations` return the Mongoose query promise without `async`/`await` so `storeDown(..., 'find', ...)` still throws on the same path as pre-port code, and leave PR A's recording JSON untouched.
- Why: #6891 F1 — editing step 35 broke replay of PR A's 69-step suite on the port head (39/40 before rebase; 69/69 after revert).
- Source: #6891 fix round 1
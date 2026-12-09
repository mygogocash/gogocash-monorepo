# A store-failure effect records the call's arguments, so mark it too

- Lesson: `storeFailures` records the arguments of every call it fails or stubs. A stubbed write (the duplicate key on an upsert, say) therefore records the full update it was given, including a hashed code or token that the spec already replaces with a marker in `commands` and `rows`. Pass the `failures` source through the same marker wrapper as the other effects, and search the new recordings for the raw value (for bcrypt, `$2b$`) before the first commit.
- Why: #6405 Part Q1b, PR A. Step 126 stubs a duplicate key on the code upsert; its `failures` effect held the raw bcrypt hash of the code while `commands` and `rows` held the marker. Wrapping `failures` with `marked()` and re-recording the one step fixed it.
- Source: #6405 Part Q1b, PR A

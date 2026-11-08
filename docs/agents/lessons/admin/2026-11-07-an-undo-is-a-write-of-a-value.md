# An Undo is a write of a value read earlier: read the record again and send only if it is as your change left it

- Lesson: When a toast's Undo (or any later write) sends back a value captured before, and the route takes no expected value (PATCH /admin/:id has no `expectedRole`), read the record just before the write and send only when its stored role and countries still equal what your change left; otherwise say what it is now, send nothing and read the list again. Do the same read before the first write too, since a cached list can already be stale when the dialog opens, and take the old value for Undo from that read.
- Why: Admin users' Undo wrote back the role from the cached row with no read, so after another Super Admin locked an account down to Viewer, Undo silently made it Super Admin again; the countries save beside it already read first (#5159 M-1). A server precondition closes the window fully but is an API contract change.
- Source: #5705 (PR #5802 review round 1, M1)

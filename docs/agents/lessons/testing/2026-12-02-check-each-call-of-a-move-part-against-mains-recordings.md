# Check each call of a move Part against main's recordings

- Lesson: Before you build a move, find a recording on main for each call the Part moves. Search the recording folders for the call's collection and `op`. A Part can have most of its calls recorded and still need a PR A for one call. Make that PR A record only the calls that have no recording, and keep the older set byte for byte.
- Why: #6396 Part 10 moves five product-access member reads. The Part 2 service set already recorded four of them. The reach summary's `aggregate` on `users` had only a unit "reads pin" on a fake model, so no real-MongoDB recording showed its `$match`, `$group` or 5 s `maxTimeMS`.
- Source: #6396 Part 10, PR A

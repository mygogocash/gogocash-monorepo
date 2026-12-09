# An "as read" save needs a case that changes the row between the read and the write

- Lesson: A port method that writes a document as read needs a contract case that changes the stored row between the read and the write, on both legs, and the in-memory stand-in must refuse a stale versioned save as MongoDB does. For a count, replace the stored value after the read and expect the read value plus one. For a save that replaces a list, read twice, save the first copy, and expect the second save to reject and leave the row as the first save wrote it. Add the same pair for a save that changes no list, which Mongoose does not guard, so no adapter adds a guard there.
- Why: No #7943 contract case changed the row between `readCode()` and the write. So a re-read, an atomic `$inc` and a dropped version filter (A25, A26, A27, A31) passed both legs, and the stand-in accepted the stale spend that MongoDB refused.
- Source: #7943

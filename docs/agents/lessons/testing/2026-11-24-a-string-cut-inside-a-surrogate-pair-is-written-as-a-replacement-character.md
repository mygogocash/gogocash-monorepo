# A string cut inside a surrogate pair is written as a replacement character

- Lesson: When a text that was cut by length is written to a file and compared with a rebuilt copy later, call `toWellFormed()` on the rebuilt text first, or cut on a code point boundary.
- Why: A cut at 100,000 UTF-16 units can leave half of a surrogate pair. `writeFileSync` writes that half as U+FFFD, so the bytes on disk no longer equal the string in memory, and a byte-for-byte check of the file against a second rendering fails.
- Source: the CI reviewer v2 build of 24 Nov 2026, the successor of #6969 (slice 2)

# Delete stale files before writing on a case-insensitive filesystem

- Lesson: In a list-write-delete generator, delete stale files before writing new ones (or compare by file identity rather than filename) on case-insensitive disks such as APFS.
- Why: Writing `foo` updates an existing `Foo` inode on a case-insensitive disk, so deleting stale `Foo` afterward removes the freshly written file.
- Source: #6979 (`notes/reviews/6979-75a2933-firstpass.md`)

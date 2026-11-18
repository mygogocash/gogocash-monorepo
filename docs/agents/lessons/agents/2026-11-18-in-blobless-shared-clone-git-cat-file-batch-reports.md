# In a blobless shared clone git cat-file --batch reports missing blobs and the scanner skips them silently

- Lesson: In a blobless shared clone git cat-file --batch reports missing blobs and the scanner skips them silently, so a clean verdict can be vacuous: count missing blobs with GIT_NO_LAZY_FETCH=1 first, and fetch only ordinary-path blobs, never the payload.
- Why: The hourly-sweep emulation had 107 of 33,176 blobs absent until counted.
- Source: #6760 ([6760-63ab57a])

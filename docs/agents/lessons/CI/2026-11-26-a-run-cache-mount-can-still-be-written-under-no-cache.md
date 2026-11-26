# A RUN cache mount can still be written under no-cache

- Lesson: With `--no-cache`, BuildKit prunes the cache mounts of the `RUN` steps it re-runs, and a concurrent build that shares the mount can still write into it. On Depot that storage is the project cache every build in the project shares. A reader-side `no-cache` flag also needs a check that no release Dockerfile uses a cache mount.
- Why: #7031's review found that `--no-cache` does not keep a shared cache mount empty for the whole build.
- Source: #7031 (`notes/reviews/7031-b596eb2-firstpass.md`, `notes/reviews/7031-b596eb2.md`)

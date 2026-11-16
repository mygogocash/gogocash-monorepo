# setup-android v4 has no tools package

- Lesson: setup-android v4 cmdline-tools 20.0 has no tools package, so sdkmanager exits 1.
- Why: On 2 Oct 2026 that missing package was one reason the Depot native-android lane had been dead since 15 Sep. The fix landed in #3102.
- Source: #3102

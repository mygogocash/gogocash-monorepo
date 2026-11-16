# Bound `openStill` image waits, and fail the CI pin if the wait is not awaited

- Lesson: Make `openStill` wait for fonts and for in-view images with a short limit, name the stuck image in the failure, and pin in CI that the wait is awaited.
- Why: A stuck in-view image used to burn the 90 s test timeout. With a 15 s limit it fails by name in about 16 s, and the `ci-workflows` pin fails when that wait is not awaited.
- Source: #6331

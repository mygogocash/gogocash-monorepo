# Validate required specs before running the discovered suite

- Lesson: Check that every explicitly listed spec is a file before adding it to the discovered suite. Test a missing spec while other specs still pass.
- Why: Discovery can silently drop a renamed or deleted spec. The remaining tests can pass and report complete coverage for the smaller set.
- Source: #7143

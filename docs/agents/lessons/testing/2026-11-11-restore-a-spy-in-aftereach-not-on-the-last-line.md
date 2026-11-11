# Restore a spy in afterEach, never on the test's last line

- Lesson: A spy on a global getter (`vi.spyOn(navigator, "onLine", "get")`) is restored in the file's `afterEach` (keep it in a `let` that the test sets), not by a `mockRestore()` as the test's final statement. Run the file alone after any assertion change in a test that holds a spy.
- Why: When an earlier assertion in the offline test failed, the final `mockRestore()` never ran. `navigator.onLine` stayed false for every later test in `MemberMergePage.test.tsx`, so three unrelated network-error tests failed on a missing alert and hid the one real failure.
- Source: #5710 (E5, Members section, 11 Nov 2026)

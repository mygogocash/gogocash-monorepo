# In a copy test, click with the static `userEvent.click`: `userEvent.setup()` swaps `navigator.clipboard`

- Lesson: A test that asserts what was written to the clipboard (a `writeText` spy on `navigator.clipboard`) must use the static `userEvent.click(...)`; a `userEvent.setup()` instance installs its own clipboard stub over the spy, so the spy sees nothing, and a "was not copied" check in the same test passes for the wrong reason.
- Why: The first "Copy for AI never holds the picture" test failed with `Cannot read properties of undefined (reading '0')` on `writeText.mock.calls[0]`, although the copy had worked.
- Source: #5710 (E4)

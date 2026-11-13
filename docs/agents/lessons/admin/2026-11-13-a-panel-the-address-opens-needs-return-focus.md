# A panel the address opens has no opener after a Safari tap: give DetailPanel a `returnFocus`

- Lesson: When a row opens its panel by writing the address (not by setting state in the click), pass `DetailPanel` a `returnFocus` that finds the last opened record's row at close time (keep row nodes and the last opened key in refs), and pin it with `lagAddress()` plus `fireEvent.click` (which, like a Safari tap, does not focus the row), then Close and expect the row to hold focus.
- Why: Next 16 applies the history write a task after the press, while the kit keeps a pressed control for one task only, so in Safari, iOS and Firefox on macOS the panel records no opener and Close, Escape and Back to the list leave focus on the body; a state-driven open committed inside the click and never showed it, and no page test checked focus after Close.
- Source: #6196 review round 5 (M1)

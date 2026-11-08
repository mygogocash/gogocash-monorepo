# Render an inert-walk fixture as a fragment so the test container plays the app's root

- Lesson: A test that checks what a walk "up to the body's child" makes inert must render its fixture as a fragment, so RTL's container (itself a body child) stands where the app's root stands. A fixture with its own root `div` adds a level, and a walk that stops one level early still passes. Likewise, a capture-phase listener that must run before React's handler needs a test where the handler renders inside the click (`flushSync`), because `fireEvent` runs every listener before React renders, so a bubble-phase listener also passes there.
- Why: Review round 1 of the phone sheet (#5777) had a walk mutant (dock, rail and Skip link left live in the real frame) and a bubble-phase mutant (no opener after a Safari tap in a real browser) both survive the sheet tests.
- Source: card #5707 (S10, review round 1 M1)

# A shared kit part never takes focus as a fallback in its close cleanup, and page tests render inside `<main>`

- Lesson: When a dialog or panel closes and its opener has gone, let the page name where focus goes (`returnFocus`, ending at `focusablePage(main)`), and keep the kit part from moving focus on its own past that. Render page tests inside a `<main>`, as the frame does, so a fallback to the main panel shows up in them.
- Why: React runs a closing dialog's effect cleanup before the page's own effects in the same update. Many pages move focus themselves once a dialog closes, but only while focus is on the body, so a `Dialog` fallback to `main` broke six pinned focus fixes on three pages. CI stayed green because no page test rendered a `<main>`, which left the fallback with nothing to focus (round 1 M1).
- Source: #5810 (card #5710, review round 1 M1)

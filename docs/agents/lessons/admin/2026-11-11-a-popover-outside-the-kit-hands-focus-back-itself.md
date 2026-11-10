# A popover outside the kit's Dialog hands focus back to its trigger itself

- Lesson: A redesign menu or popover built outside the kit's `Dialog` (an autofocused search box that unmounts on close) must focus its trigger button itself on Escape and on a pick, and only when focus is still inside it or has fallen to the page, so a control the admin moved to is left alone. Pin each close path with `document.activeElement`, not only "the menu closed". To find the same gap, list the Escape handlers in `src/redesign` whose file never calls `.focus()`.
- Why: `brands/CountryPicker.tsx`, the Brands "More countries" menu, closed on Escape by unmounting its focused search box, so focus fell to `<body>` and a keyboard admin lost their place; its only test checked that the menu closed. Of the 12 redesign files that handle Escape it was the one with no `.focus()` call.
- Source: #5307 (C3, 11 Nov 2026)

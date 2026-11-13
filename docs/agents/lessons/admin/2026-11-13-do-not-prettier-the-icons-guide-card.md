# Leave the Icons guide card's preview.html as generated: Prettier breaks its test

- Lesson: Do not run `prettier --write` on `docs/design/admin-redesign/guide/components/Icons/preview.html`. Regenerate its `<symbol>` lines and `<figure>` grid from `frameIcons.tsx` and `dashboardIcons.tsx`, one element per line, as the file already is.
- Why: `frameIcons.test.tsx` reads the card with one-line patterns (`<symbol id="gi-…"><path d="…"`). Prettier wraps those lines, the test then finds no icons and fails. The file was never Prettier-formatted on main.
- Source: admin icon picks, 13 Nov 2026 (this PR)

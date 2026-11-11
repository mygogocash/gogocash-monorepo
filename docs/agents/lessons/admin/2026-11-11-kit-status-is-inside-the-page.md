# The kit's pre-mounted status is inside the page, not the last status on the body

- Lesson: When a failed read must keep the status region that was already on the page, take the last `role="status"` inside the page (`[data-page-width]`). Do not use `screen.getAllByRole("status").at(-1)` on a page that renders `Toast`.
- Why: `Toast` portals its own empty status onto `document.body`, so it is last. Home page banner's offline and 429 tests captured that empty node. The kit's region, mounted beside the loading block, never received "You are offline." or the rate-limit countdown, and `isConnected` on the toast proved nothing.
- Source: #5710 (E5, Home page banner, 11 Nov 2026)

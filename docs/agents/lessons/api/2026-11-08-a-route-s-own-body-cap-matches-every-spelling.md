# A route's own body cap matches every spelling Express routes to it, not only the exact path

- Lesson: When one route gets a smaller body limit than the global 256 KB parsers (a webhook, a signed callback), register its parser before them with `app.use`, match the path case-insensitively with an optional trailing slash (`/^\/webhooks\/resend\/?$/i`), read every content type (`raw({ type: () => true })`), and set `req.rawBody` in its `verify` callback the way Nest's `rawBody: true` does; pin `/Webhooks/Resend` and `/webhooks/resend/` over the limit in an HTTP spec.
- Why: Express 5's router ignores case and a trailing slash (a signed event of 64 KiB + 1 answered 200 on both spellings before the fix), so a cap keyed on the exact `req.path` leaves them at 256 KB, and a JSON-only cap leaves a urlencoded body to the 256 KB urlencoded parser. A cap that widens the limit (the member-merge 6 MiB parser) is the opposite case and must match the exact path only.
- Source: #5862 (W-4)

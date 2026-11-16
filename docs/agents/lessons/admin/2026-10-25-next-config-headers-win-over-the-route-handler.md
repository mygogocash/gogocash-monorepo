# next.config headers win over the same header from a route handler

- Lesson: A security header a Next route handler must control has to be left out of the matching `headers()` rule, or merged into that one policy. Prove it with `curl -sI` on the running server, not on the handler's `Response`.
- Why: On 25 Oct 2026, reviewing #3632 on Next 16.4.2, `headers()` set `frame-ancestors 'none'` on `/:path*` and the admin BFF set a sandbox `Content-Security-Policy`. The browser received only the config header, because the server appends a handler header only when the response does not already carry that name. The handler unit test still passed.
- Source: #3632

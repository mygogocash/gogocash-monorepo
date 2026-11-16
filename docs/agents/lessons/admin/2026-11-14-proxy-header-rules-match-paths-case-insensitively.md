# Put `frame-ancestors 'none'` directly on proxy-built responses

- Lesson: Attach `Content-Security-Policy: frame-ancestors 'none'` directly on every response built by the admin proxy (including no-session 401s and access-denial responses), rather than relying on Next header rules alone.
- Why: A local dev-server check showed the no-session 401 for `/api/backend/` carried no CSP. Next matches header rules case-insensitively, so a wrong-case path such as `/api/Backend/x` gets that same 401 with no CSP.
- Source: #6319

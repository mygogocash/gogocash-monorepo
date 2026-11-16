# A short code allowlist drops a real TLS error code

- Lesson: A redacted driver error may keep a code only when it matches `^[A-Za-z0-9_]{1,64}$`. `ERR_TLS_CERT_ALTNAME_INVALID` is 29 characters, so a 16-character cap drops it and the caller sees "no code". Do not use the repository name as a leak canary: it is in every stack path.
- Why: The pool's certificate failure is a real Node altname error, and the first cap reported no code after a correct wrap. A canary of `gogocash` failed every redacted stack because the worktree path contains it.
- Source: #6408

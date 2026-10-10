# @gogocash/workers-kernel

The Workers side of the API's authentication ([approved program P2/W0](../../docs/migration/approved-program.md#p2), "Kernel and data"). A Worker that serves an op must accept and reject exactly the tokens Nest does. The P2 exit calls this **JWT cross-verification green**.

## What is here (slice 1)

| Module | Role |
| --- | --- |
| `src/hs-jwt.ts` | `verifyNestHs`: verifies the API's HS-signed JWTs with the rules of jsonwebtoken 9.0.3, the library under `@nestjs/jwt`. Uses WebCrypto only. |
| `src/nest-claims.ts` | The checks each guard runs after the signature and before its first database read, with the API's own 401 messages: `verifyMemberAccess` (FirebaseAuthGuard), `verifyMemberRefresh`, `verifyOtpTempToken`, `verifyAdminAccess` (AuthAdminGuard, including the native and MCP generation switches). |

Each claim function ends where the guard would read the database, and says what it would read:

| Decision | Next step in Nest |
| --- | --- |
| `needs_db: users.session_version` | The `users` row's `disabled` and `session_version` (member access) |
| `needs_db: users.refresh` | The refresh path's user checks |
| `needs_db: useradmins.session_version` | The admin row: 503 on a read error, 401 when missing, then a strict version match |
| `firebase_path` | The token was not a backend JWT, so Nest tries a Firebase ID token next |

Those reads come from the bridge's first read-models (auth fields, admin roles, terms). Until then a Worker hands the request to Nest.

## Matching jsonwebtoken exactly

`verifyNestHs` reproduces jsonwebtoken 9.0.3 with a string secret and no options:

- The token must match jws's pattern and carry a signature. Padding, `+` and `/` are refused.
- The header is decoded with Node's lenient base64 into latin1, and must be truthy JSON. The payload is decoded as UTF-8: it must parse when the header says `typ: "JWT"`, and any remaining string is parsed and kept if it is an object.
- `alg` must be HS256, HS384 or HS512.
- The HMAC key is the UTF-8 bytes of the secret, untrimmed. The signature is compared as **canonical base64url text**, so a non-canonical final digit is refused even though it decodes to the same bytes.
- `nbf` and `exp` are optional, must be numbers, and have zero tolerance: reject when `nbf > now` or `now >= exp`, with now in whole seconds.

**The proof:** `test/hs-jwt.spec.ts` verifies each token with jsonwebtoken itself and with the kernel, and requires the same verdict, header and claims.
- **Corpus:** each algorithm under four secrets (with spaces and Unicode), every `exp`/`nbf` edge, `alg: none`, RS256 and lowercase headers, truthy and falsy non-object headers, payload-typing rules, lenient and non-canonical base64, latin1 headers, invalid UTF-8, and 4,000 random mutations of valid tokens.
- **Mutations:** six deliberate verifier bugs each fail it:
  - an off-by-one `exp`
  - comparing signatures as bytes
  - a UTF-8 header
  - skipping the second payload parse
  - a trimmed secret
  - decoding a lone trailing digit

The claim tests mirror `apps/api/src/auth/firebase-auth.guard.backend-token.spec.ts` and `apps/api/src/admin/jwt-auth-admin.guard.spec.ts`, signed with the same jsonwebtoken.

## Not yet

- Firebase ID tokens (Google x509 certificates).
- The Access JWT for the MCP exchange (the gateway's `access-jwt.mjs` covers the control plane).
- Admin passwords: the API uses native `bcrypt`, so `$2y$` hashes compare false there; `bcryptjs` would need that pinned.
- Partner scrypt credentials.
- The rate limiter Durable Object.

Each comes with the first op that needs it. The program names `jose`; this slice uses WebCrypto directly, because exact parity with jsonwebtoken's quirks is easier to prove than an adapter over a library with different rules.

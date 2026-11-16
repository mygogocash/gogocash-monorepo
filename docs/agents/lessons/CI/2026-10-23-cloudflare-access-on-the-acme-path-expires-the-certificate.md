# Cloudflare Access on the ACME path expires the origin certificate

- Lesson: Keep `/.well-known/acme-challenge/*` out of Cloudflare Access. Do not leave Full (strict) on a hostname whose renewal Access is blocking.
- Why: On 23 Oct the admin hostname, behind Access and Full (strict), served the login page to HTTP-01. The origin certificate expired and clients saw 526 from 16:11 UTC until about 02:45 UTC on 24 Oct. The API certificate stayed valid because that host is not behind Access, and the same block was already on the preview admin, whose certificate was due on 4 Nov.
- Source: #6655 (this PR), coordinator's notes, 23 Oct

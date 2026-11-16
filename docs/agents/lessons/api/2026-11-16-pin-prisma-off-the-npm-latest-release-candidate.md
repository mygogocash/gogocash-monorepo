# Pin Prisma off the npm latest release candidate

- Lesson: For money paths pin `prisma`, `@prisma/client`, and `@prisma/adapter-pg` to the 7.10.1 line. Read amounts as exact text, and send Prisma transactions through the pooled Neon endpoint.
- Why: On 16 Nov 2026 (#6341) npm `latest` was an 8.0 release candidate. The Prisma library test returned an amount without its scale and sent the isolation level as a second statement. The direct Neon endpoint left a session trace. The pooled one did not.
- Source: #6341

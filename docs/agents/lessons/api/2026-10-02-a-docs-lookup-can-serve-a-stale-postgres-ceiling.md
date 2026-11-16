# A docs lookup can serve a stale Postgres ceiling

- Lesson: When a library lookup and the vendor docs disagree on a version ceiling, trust the dated vendor page and re-check it before a major-version choice.
- Why: On 2 Oct 2026, during #3104, a docs lookup said Cloudflare Hyperdrive supported PostgreSQL through 17.x. The vendor docs updated on 30 Sep 2026 said 9.0 through 18.x, so the 17-versus-18 call was still open.
- Source: #3104

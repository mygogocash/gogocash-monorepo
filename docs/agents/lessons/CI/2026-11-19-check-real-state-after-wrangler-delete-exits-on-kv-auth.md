# Check real Cloudflare state when wrangler delete exits 1 on KV permissions

- Lesson: After `wrangler delete <worker>` fails with KV `Authentication error [code: 10000]`, verify real state via API (scripts 404, containers and images lists) before treating the delete as failed, and either give the teardown token KV read permission or guard each step with its own state check.
- Why: `wrangler delete` deletes the Worker first and then lists account KV namespaces, so a restricted token without KV permission exits 1 after deleting the Worker and `set -e` halted the S0.20 teardown before deleting the container image.
- Source: #6354, coordinator notes, 18 Nov 2026

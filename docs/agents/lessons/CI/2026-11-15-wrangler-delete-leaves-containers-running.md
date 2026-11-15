# Delete a Worker's container application before the Worker

- Lesson: To remove a Worker that owns a Cloudflare Container, run `wrangler containers delete <application id>` first, then `wrangler delete --force`, then delete the image with `wrangler containers images delete <name>:<tag>`, and check `wrangler containers list` and `wrangler containers images list` are empty.
- Why: In a non-interactive shell, or with `--force`, `wrangler delete` (4.158.0) only warns that the container application "keeps running and billing now that the Worker is gone"; an agent's shell is non-interactive, so the instance keeps billing.
- Source: PR #6488 (#6354, the S0.20 spike README, delete steps)

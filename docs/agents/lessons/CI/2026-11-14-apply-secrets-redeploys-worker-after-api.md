# Stop worker crons before using `railway-apply-secrets.sh` for a database URI cutover

- Lesson: Stop `gogocash-worker` crons before running `scripts/railway-apply-secrets.sh` for a database URI switch, or do not use that script for the cutover.
- Why: The script redeploys `gogocash-worker` last after `gogocash-api`, so worker crons would keep writing to the old database while the API writes to the new one.
- Source: #6387 (#6355)

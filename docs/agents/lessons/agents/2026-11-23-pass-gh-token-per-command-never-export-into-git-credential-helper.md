# Pass GH_TOKEN per gh command so it never leaks into git credential helper

- Lesson: Never `export GH_TOKEN` in a wrapper script because git's credential helper picks it up and `push-by-sha` sees `x-access-token` instead of the local credential user and exits 3. Pass `GH_TOKEN=$TOK gh ...` per call and verify `LANDED <sha>` before waiting on CI.
- Why: In `merge-chain.sh` for #6861, an exported `GH_TOKEN` caused `merge-main-regen` to fail its push locally while the chain waited on CI for an unpushed head.
- Source: #6861 (coordinator inbox), 21 Nov 2026
